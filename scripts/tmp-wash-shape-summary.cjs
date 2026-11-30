#!/usr/bin/env node
/**
 * 流水盘形状普查·汇总（本地纯计算；输入=tmp-wash-shape-scan 的 *.tokens.jsonl / *.sellers.jsonl）
 * 用法：node scripts/tmp-wash-shape-summary.cjs <产物目录> [案源票地址]
 */
'use strict';
const fs = require('fs');
const path = require('path');

const DIR = process.argv[2];
const CASE = (process.argv[3] || '0x4651d249efbfe7508456a3e4c13ec69926f77777').toLowerCase();
if (!DIR) { console.error('缺产物目录'); process.exit(1); }

const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.tokens.jsonl'));
const isWindow = (f) => f.startsWith('win-');
const load = (f) => fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

const pct = (a, b) => (b > 0 ? (a / b * 100).toFixed(2) + '%' : '-');
const quant = (arr, q) => { if (!arr.length) return null; const s = [...arr].sort((a, b) => a - b); const i = Math.min(s.length - 1, Math.max(0, Math.round((s.length - 1) * q))); return s[i]; };
const fmt = (v, d = 1) => (v == null ? '-' : Number(v).toFixed(d));
const band = (mc) => (mc < 4000 ? '<4K' : mc < 8000 ? '4-8K' : mc < 15000 ? '8-15K' : mc < 25000 ? '15-25K' : '>=25K');
const BANDS = ['<4K', '4-8K', '8-15K', '15-25K', '>=25K'];
// 跌幅直方图（跌幅为负数；桶按由深到浅）：ubs=[上界(不含),下界(含)]，如 [-45,-50] = (-50,-45]
const hist = (vals, ubs) => { const h = new Array(ubs.length + 1).fill(0); for (const v of vals) { let k = ubs.length; for (let i = 0; i < ubs.length; i++) if (v > ubs[i][1] && v <= ubs[i][0]) { k = i; break; } h[k]++; } return h; };

for (const plat of ['flap', 'fourmeme']) {
  const winFiles = files.filter((f) => f.endsWith(`.${plat}.tokens.jsonl`) && isWindow(f));
  const all = winFiles.flatMap(load);
  const elig = all.filter((t) => t.n >= 10 && t.maxMC > 0);
  console.log(`\n${'═'.repeat(100)}\n【${plat}】窗口缓存 ${winFiles.length} 个：票 ${all.length}；可分类（tick≥10 ∧ 市值>0）${elig.length}；低活跃/无价 ${all.length - elig.length}`);

  // S2 现行类别分布
  const cats = new Map();
  for (const t of all) cats.set(t.cat, (cats.get(t.cat) || 0) + 1);
  console.log('S2 现行分类（复算）:', [...cats.entries()].sort((a, b) => b[1] - a[1]).map(([c, k]) => `${c} ${k}(${pct(k, all.length)})`).join(' | '));

  // S3 闪崩深度：市值≥4K ∧ 现行非流水盘
  const base = elig.filter((t) => t.maxMC >= 4000 && t.cat !== 'wash' && t.cat !== 'high_mcap_wash');
  const washN = all.filter((t) => t.cat === 'wash').length;
  const hmwN = all.filter((t) => t.cat === 'high_mcap_wash').length;
  console.log(`S3 现行 wash ${washN} / high_mcap_wash ${hmwN}；市值≥4K 且现行非流水盘的票 ${base.length}`);
  const ubs = [[-50, -1e9], [-45, -50], [-40, -45], [-35, -40], [-30, -35], [-25, -30], [-20, -25], [-15, -20], [-10, -15], [0, -10]];
  const labs = ['≤-50', '(-50,-45]', '(-45,-40]', '(-40,-35]', '(-35,-30]', '(-30,-25]', '(-25,-20]', '(-20,-15]', '(-15,-10]', '(-10,0]'];
  for (const W of ['8000', '30000']) {
    const vals = base.map((t) => t.dNR[W]).filter((v) => v != null);
    const h = hist(vals, ubs);
    console.log(`   ${+W / 1000}s 窗最深跌幅（带「起不来」）: 无合格谷底 ${base.length - vals.length} | ` + h.map((c, i) => `${labs[i]}:${c}`).join(' | '));
  }
  for (const b of BANDS.slice(1)) {
    const inB = base.filter((t) => band(t.maxMC) === b);
    console.log(`   带内 ${b.padStart(6)}（${inB.length} 票）现行类别: ` + [...inB.reduce((m, t) => m.set(t.cat, (m.get(t.cat) || 0) + 1), new Map()).entries()].sort((a, b2) => b2[1] - a[1]).map(([c, k]) => `${c} ${k}`).join(' | '));
  }
  console.log('   按市值带（8s 窗 dNR ≤-30 的票 / 带内票数）: ' + BANDS.map((b) => { const inB = base.filter((t) => band(t.maxMC) === b); return `${b} ${inB.filter((t) => t.dNR['8000'] != null && t.dNR['8000'] <= -30).length}/${inB.length}`; }).join(' | '));

  // S4 候选规则新增量
  const rules = [[8000, -25], [8000, -30], [8000, -35], [8000, -40], [8000, -45], [15000, -30], [15000, -35], [30000, -25], [30000, -30], [30000, -35], [30000, -40], [60000, -30], [60000, -35]];
  console.log('S4 候选规则新增流水盘（市值≥4K ∧ 现行非 wash/high_mcap_wash ∧ 窗内最深跌幅≤D ∧ 起不来）');
  console.log('   规则(窗/跌幅)   新增票    占可分类票   相对现行 wash 倍数   按市值带 <4K外: ' + BANDS.slice(1).join(' / '));
  const newly = {};
  for (const [W, D] of rules) {
    const set = base.filter((t) => t.dNR[String(W)] != null && t.dNR[String(W)] <= D);
    newly[`${W}/${D}`] = set;
    const byB = BANDS.slice(1).map((b) => set.filter((t) => band(t.maxMC) === b).length);
    console.log(`   ${String(+W / 1000).padStart(3)}s/${String(D).padStart(4)}%   ${String(set.length).padStart(6)}    ${pct(set.length, elig.length).padStart(8)}      ${(set.length / Math.max(washN, 1)).toFixed(2)}×            ${byB.join(' / ')}`);
  }

  console.log('S4b 新增集按现行类别拆（8s/-30 | 8s/-35 | 8s/-40 | 30s/-35）: ' + ['normal', 'quality', 'high_mcap', 'pump_dump', 'low_quality'].map((c) => { const n = all.filter((t) => t.cat === c && t.maxMC >= 4000).length; return `${c} ${['8000/-30', '8000/-35', '8000/-40', '30000/-35'].map((k) => `${newly[k].filter((t) => t.cat === c).length}/${n}`).join(' ')}`; }).join(' | '));
  // S4c 参与者感知规则：在价格形状上叠加「同步卖出钱包数」（相邻两块内不同卖家数）
  console.log('S4c 叠加同步卖出钱包数后的新增量（段=该规则首个合格谷底）:');
  for (const [k, segKey] of [['8000/-30', '8/-30'], ['8000/-35', '8/-35'], ['8000/-40', '8/-40'], ['30000/-35', '30/-35']]) {
    const set = newly[k].filter((t) => t.seg[segKey]);
    const parts = [4, 6, 8].map((thr) => `同步≥${thr}: ${set.filter((t) => t.seg[segKey].syncMax >= thr).length}(${pct(set.filter((t) => t.seg[segKey].syncMax >= thr).length, washN)})`);
    const fe = set.filter((t) => t.seg[segKey].nBought > 0 && t.seg[segKey].nFullExit / t.seg[segKey].nBought >= 0.99).length;
    console.log(`   ${k.padEnd(9)} ${String(set.length).padStart(5)} → ${parts.join(' | ')} | 卖家全清仓 ${fe}(${pct(fe, set.length)}) | 同步≥4∧全清仓 ${set.filter((t) => t.seg[segKey].syncMax >= 4 && t.seg[segKey].nBought > 0 && t.seg[segKey].nFullExit / t.seg[segKey].nBought >= 0.99).length}`);
  }
  // S5 新增票画像
  const segStatsView = (set, key, title) => {
    console.log(`\nS5 ${title}：${set.length} 票；有段特征（W=8 首个合格谷底）${set.filter((t) => t.seg[key]).length}`);
    const segs = set.filter((t) => t.seg[key]).map((t) => t.seg[key]);
    const dist = (name, fn, buckets) => {
      const vals = segs.map(fn);
      console.log(`   ${name}: ` + buckets.map(([lo, hi, lab]) => `${lab} ${vals.filter((v) => v >= lo && (hi == null ? true : v < hi)).length}`).join(' | '));
    };
    dist('卖出钱包数', (s) => s.nSellW, [[1, 2, '1'], [2, 3, '2'], [3, 4, '3'], [4, 6, '4-5'], [6, 11, '6-10'], [11, null, '11+']]);
    dist('相邻两块同步卖出钱包数', (s) => s.syncMax, [[1, 2, '1'], [2, 3, '2'], [3, 4, '3'], [4, 6, '4-5'], [6, 11, '6-10'], [11, null, '11+']]);
    dist('卖家清仓比例(清仓卖家/有买入卖家)', (s) => (s.nBought ? s.nFullExit / s.nBought : -1), [[-1, 0, '无买入'], [0, 0.5, '<50%'], [0.5, 0.99, '50-99%'], [0.99, 1.01, '100%']]);
    dist('卖家首买离散度(秒)', (s) => s.entrySpanSec, [[0, 1, '<1'], [1, 6, '1-5'], [6, 16, '6-15'], [16, 31, '16-30'], [31, 61, '31-60'], [61, 121, '61-120'], [121, null, '120+']]);
    dist('谷底距开盘(秒)', (s) => s.floorRelSec, [[0, 31, '<30'], [31, 61, '30-60'], [61, 121, '60-120'], [121, 301, '2-5min'], [301, 1801, '5-30min'], [1801, null, '30min+']]);
    console.log('   峰值涨幅 maxChg 分位(10/25/50/75/90)%: ' + ['0.1', '0.25', '0.5', '0.75', '0.9'].map((q) => fmt(quant(set.map((t) => t.maxChg).filter((v) => v != null), +q), 0)).join(' / ') + '；最终涨幅 finalChg 分位: ' + ['0.1', '0.25', '0.5', '0.75', '0.9'].map((q) => fmt(quant(set.map((t) => t.finalChg).filter((v) => v != null), +q), 0)).join(' / '));
    dist('段内卖出额 BNB', (s) => s.sellBnb, [[0, 0.2, '<0.2'], [0.2, 0.5, '0.2-0.5'], [0.5, 1, '0.5-1'], [1, 2, '1-2'], [2, 5, '2-5'], [5, null, '5+']]);
    dist('段历时(秒)', (s) => s.spanMs / 1000, [[0, 1, '<1'], [1, 3, '1-3'], [3, 9, '3-8'], [9, null, '9+']]);
  };
  segStatsView(newly['8000/-30'], '8/-30', 'W=8s D=-30% 新增集');
  segStatsView(newly['8000/-40'], '8/-40', 'W=8s D=-40% 新增集');

  segStatsView(all.filter((t) => (t.cat === 'wash' || t.cat === 'high_mcap_wash') && t.seg['8/-50']), '8/-50', '现行 wash/high_mcap_wash（闪崩≤-50%）基线');
  // 同步性细分：W=8 D=-30 新增集按「相邻两块同步卖出钱包数」拆
  const n30 = newly['8000/-30'].filter((t) => t.seg['8/-30']);
  console.log('\nS5b W=8s D=-30% 新增集按同步卖出钱包数拆（同步=相邻两块内不同卖家数）:');
  for (const [lo, hi, lab] of [[1, 2, '1'], [2, 3, '2'], [3, 4, '3'], [4, 6, '4-5'], [6, 11, '6-10'], [11, null, '11+']]) {
    const s = n30.filter((t) => t.seg['8/-30'].syncMax >= lo && (hi == null || t.seg['8/-30'].syncMax < hi));
    const fullExit = s.filter((t) => t.seg['8/-30'].nBought > 0 && t.seg['8/-30'].nFullExit / t.seg['8/-30'].nBought >= 0.99).length;
    console.log(`   同步 ${lab.padStart(5)}: ${String(s.length).padStart(5)} 票（${pct(s.length, n30.length)}）| 卖家全清仓 ${pct(fullExit, s.length)} | 峰值涨幅中位 ${fmt(quant(s.map((t) => t.maxChg).filter((v) => v != null), 0.5), 0)}% | 段卖出额中位 ${fmt(quant(s.map((t) => t.seg['8/-30'].sellBnb), 0.5), 2)} BNB`);
  }

  // S6 案源票位置
  const cs = all.find((t) => t.tok === CASE);
  if (cs) {
    const set30 = newly['8000/-30'];
    const lt = (arr, v) => arr.filter((x) => x < v).length;
    const drops = set30.map((t) => t.dNR['8000']);
    const syncs = set30.map((t) => (t.seg['8/-30'] ? t.seg['8/-30'].syncMax : 0));
    const ws = set30.map((t) => (t.seg['8/-30'] ? t.seg['8/-30'].nSellW : 0));
    const csSeg = cs.seg['8/-30'];
    console.log(`\nS6 案源 ${CASE.slice(0, 10)}：cat=${cs.cat} maxMC=$${cs.maxMC} dNR8=${cs.dNR['8000']} dNR30=${cs.dNR['30000']}；段(8/-30)=${JSON.stringify(csSeg)}`);
    console.log(`   在 W=8s D=-30% 新增集（${set30.length} 票）中的位置：跌幅更深 than ${pct(lt(drops, cs.dNR['8000']), set30.length)} | 同步卖家数≥案源(${csSeg ? csSeg.syncMax : '-'}) 的占 ${pct(syncs.filter((v) => v >= (csSeg ? csSeg.syncMax : 0)).length, set30.length)} | 卖家数≥案源(${csSeg ? csSeg.nSellW : '-'}) 的占 ${pct(ws.filter((v) => v >= (csSeg ? csSeg.nSellW : 0)).length, set30.length)}`);
  }
}

// S7 卖家跨票复现（窗口缓存；W=8 D=-30 与 D=-50 两档对照）
console.log(`\n${'═'.repeat(100)}\nS7 砸盘段卖家跨票复现（窗口缓存；同钱包出现在多少张票的砸盘段）`);
const sfiles = fs.readdirSync(DIR).filter((f) => f.endsWith('.sellers.jsonl') && isWindow(f));
for (const key of ['8/-50', '8/-30']) {
  const wt = new Map();
  for (const f of sfiles) {
    for (const l of fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean)) {
      const r = JSON.parse(l);
      if (r.key !== key) continue;
      for (const w of r.ws) { if (!wt.has(w)) wt.set(w, new Set()); wt.get(w).add(r.tok); }
    }
  }
  const cnt = [...wt.values()].map((s) => s.size);
  const total = cnt.length;
  const b = (lo, hi) => cnt.filter((v) => v >= lo && (hi == null || v < hi)).length;
  console.log(`   [${key}] 砸盘段票数(去重) ${new Set(sfiles.flatMap((f) => fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.key === key).map((r) => r.plat + ':' + r.tok))).size}；卖家钱包 ${total}：出现 1 票 ${b(1, 2)}(${pct(b(1, 2), total)}) | 2 票 ${b(2, 3)}(${pct(b(2, 3), total)}) | 3-4 票 ${b(3, 5)}(${pct(b(3, 5), total)}) | 5-9 票 ${b(5, 10)}(${pct(b(5, 10), total)}) | 10+ 票 ${b(10, null)}(${pct(b(10, null), total)})`);
  const top = [...wt.entries()].sort((a, b) => b[1].size - a[1].size).slice(0, 15);
  console.log('   top15: ' + top.map(([w, s]) => `${w.slice(0, 10)}×${s.size}`).join('  '));
  // 案源票卖家的复现
  const caseSellers = sfiles.flatMap((f) => fs.readFileSync(path.join(DIR, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))).filter((r) => r.key === key && r.tok === CASE).flatMap((r) => r.ws);
  console.log(`   案源票砸盘段卖家（${caseSellers.length}）跨票砸盘数: ` + caseSellers.map((w) => `${w.slice(0, 8)}×${wt.get(w).size}`).join('  '));
}
