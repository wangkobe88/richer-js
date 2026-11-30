#!/usr/bin/env node
/** 流水盘形状普查·最终数字表（本地纯计算）：候选规则规模/类别构成/卖家复现/案源票落点，并导出卖家清单供 182 查案底 */
'use strict';
const fs = require('fs');
const path = require('path');
const DIR = process.argv[2];
const CASE = '0x4651d249efbfe7508456a3e4c13ec69926f77777';
const loadAll = (suffix) => fs.readdirSync(DIR).filter((f) => f.startsWith('win-') && f.endsWith(suffix))
  .flatMap((f) => fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
const pct = (a, b) => (b > 0 ? (a / b * 100).toFixed(1) + '%' : '-');
for (const plat of ['flap', 'fourmeme']) {
  const all = loadAll(`.${plat}.tokens.jsonl`);
  const sellers = loadAll(`.${plat}.sellers.jsonl`);
  const elig = all.filter((t) => t.n >= 10 && t.maxMC > 0);
  const base = elig.filter((t) => t.maxMC >= 4000 && t.cat !== 'wash' && t.cat !== 'high_mcap_wash');
  const wash = all.filter((t) => t.cat === 'wash' || t.cat === 'high_mcap_wash');
  console.log(`\n【${plat}】全部票 ${all.length} | 可分类 ${elig.length} | 现行 wash+high_mcap_wash ${wash.length}（其中 wash ${all.filter((t) => t.cat === 'wash').length}）| 市值≥4K 且现行非流水盘 ${base.length}`);
  const rules = [
    ['R-A1 价格型 8s≤-35', (t) => t.dNR['8000'] <= -35, null],
    ['R-A2 价格型 8s≤-30', (t) => t.dNR['8000'] <= -30, null],
    ['R-B1 8s≤-30∧同步≥4', (t) => t.dNR['8000'] <= -30, 4],
    ['R-B2 8s≤-30∧同步≥6', (t) => t.dNR['8000'] <= -30, 6],
    ['R-B3 8s≤-30∧同步≥8', (t) => t.dNR['8000'] <= -30, 8],
    ['R-C1 8s≤-35∧同步≥4', (t) => t.dNR['8000'] <= -35, 4, '8/-35'],
    ['R-C2 8s≤-35∧同步≥6', (t) => t.dNR['8000'] <= -35, 6, '8/-35'],
  ];
  const out = {};
  for (const [name, fn, sync, segKey0] of rules) {
    const segKey = segKey0 || '8/-30';
    const set = base.filter((t) => t.dNR['8000'] != null && fn(t) && t.seg[segKey] && (sync == null || t.seg[segKey].syncMax >= sync));
    const byCat = ['normal', 'quality', 'high_mcap', 'pump_dump', 'low_quality'].map((c) => `${c.slice(0, 5)} ${set.filter((t) => t.cat === c).length}`).join(' | ');
    const fullExit = set.filter((t) => t.seg[segKey].nBought > 0 && t.seg[segKey].nFullExit / t.seg[segKey].nBought >= 0.99).length;
    console.log(`   ${name.padEnd(20)} ${String(set.length).padStart(5)}（${pct(set.length, wash.length)} of 现行）| ${byCat} | 卖家全清仓 ${pct(fullExit, set.length)} | 案源票${set.some((t) => t.tok === CASE) ? '✓命中' : '✗未命中'}`);
    out[name] = set;
  }
  // 卖家复现（R-B2 与 R-C2：段=8/-30 首个合格谷底，近似）+ 导出卖家清单
  const selMap = new Map();
  for (const r of sellers) if (r.key === '8/-30') selMap.set(r.plat + ':' + r.tok, r.ws);
  for (const name of ['R-A2 价格型 8s≤-30', 'R-B2 8s≤-30∧同步≥6', 'R-C2 8s≤-35∧同步≥6']) {
    const set = out[name];
    const wt = new Map();
    for (const t of set) { const ws = selMap.get(plat + ':' + t.tok) || []; for (const w of ws) { if (!wt.has(w)) wt.set(w, new Set()); wt.get(w).add(t.tok); } }
    const cnt = [...wt.values()].map((s) => s.size);
    const b = (lo, hi) => cnt.filter((v) => v >= lo && (hi == null || v < hi)).length;
    console.log(`   ${name} 砸盘段卖家 ${cnt.length} 钱包：只出现 1 票 ${b(1, 2)}(${pct(b(1, 2), cnt.length)}) | 2 票 ${b(2, 3)} | 3-4 票 ${b(3, 5)} | 5-9 票 ${b(5, 10)} | 10+ 票 ${b(10, null)}；≥3 票的复现钱包 ${b(3, null)}(${pct(b(3, null), cnt.length)})`);
    if (name !== 'R-A2 价格型 8s≤-30') fs.writeFileSync(`/tmp/tpa-4651/sellers-${plat}-${name.includes('-35') ? 'c2' : 'b2'}.json`, JSON.stringify([...wt.entries()].map(([w, s]) => ({ w, n: s.size }))));
  }
}
// 现行 wash 票的同步度基线（对照：新规则与现行标签的形状是否同族）
for (const plat of ['flap']) {
  const all = loadAll(`.${plat}.tokens.jsonl`);
  const w = all.filter((t) => (t.cat === 'wash' || t.cat === 'high_mcap_wash') && t.seg['8/-50']);
  const d = (lo, hi) => w.filter((t) => t.seg['8/-50'].syncMax >= lo && (hi == null || t.seg['8/-50'].syncMax < hi)).length;
  console.log(`\n【对照·${plat}】现行 wash/high_mcap_wash 闪崩段同步卖家数分布：1:${d(1, 2)} 2:${d(2, 3)} 3:${d(3, 4)} 4-5:${d(4, 6)} 6-10:${d(6, 11)} 11+:${d(11, null)}（共 ${w.length}；同步≥6 占 ${pct(d(6, null), w.length)}）`);
}
