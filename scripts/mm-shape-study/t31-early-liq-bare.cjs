#!/usr/bin/env node
// T315 新臂（early_liquidity_entry / 腿 P24）裸数据画像——本地纯计算，零 DB 零网络。
// 输入（都由 182 上的只读工具产出，scp 回本地同一目录）：
//   · TOKENS_RESULT= 行   ← node scripts/tmp-t313-tokens.cjs <expId…>   （每票回合盈亏，引擎官方 FIFO 口径）
//   · p24-<实验前8位>.json.gz ← node scripts/tmp-t315-p24.cjs <expId>   （按 signalGate.legId 归因的 P24 信号瘦身记录）
// 归因口径：回合 ↔ P24 成交信号按「同票同点位类型、时间序」配对（不按类型=early_liquidity_entry 计——
//   P24 发出的信号可能被排在前面的 unfired_low_activity / steady_trend_climb 等类型先认领）。
// 纪律：w1 / w2 各自独立统计，只把两窗同向的当线索；金狗集合全是赢家，只看召回与该桶盈亏，不当胜率样本。
// 用法：node scripts/mm-shape-study/t31-early-liq-bare.cjs [--data <目录 缺省 /tmp/t315b-data>]
//           [--feature <fire 因子键> --edges e1 e2 …]   追加看任意因子的自定义分档
'use strict';
const fs = require('fs');
const zlib = require('zlib');

// ── CONFIG：本轮对拍（2026-12-09 T315 续二）──
const CONFIG = {
  tokensFiles: ['t315-tokens.txt', 't315b-tokens.txt'],          // 含 TOKENS_RESULT= 行的文件名（相对 --data）
  legId: 'buy_20_24',
  goldenSetSize: 68,
  wins: [
    { key: 'coll', name: '金狗68（集合窗）', base: 'd14104e4-698f-4e1b-898e-2f353a27f5b9', r2: '8b8f316b-19be-4509-9ac3-702f57cfd02a', s: '8b8f316b' },
    { key: 'w1', name: 'w1 36h（12-05~12-06）', base: 'dff5d7fd-ccb1-49db-905c-8895db917ff6', r2: '00469cca-abb9-4e2a-81f2-be768c0318a3', s: '00469cca' },
    { key: 'w2', name: 'w2 36h（12-06~12-08）', base: '417fd150-88e3-4ea6-b8a7-06a27c1dc0e3', r2: '6e53f67c-796a-4e54-8182-e648919558db', s: '6e53f67c' },
  ],
};

const argv = process.argv.slice(2);
const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const D = arg('--data') || '/tmp/t315b-data';
const featIdx = argv.indexOf('--feature'), edgesIdx = argv.indexOf('--edges');
const FEAT = featIdx >= 0 ? argv[featIdx + 1] : null;
const EDGES = edgesIdx >= 0 ? argv.slice(edgesIdx + 1).filter((x) => !x.startsWith('--')).map(Number) : null;

const toks = new Map();
for (const f of CONFIG.tokensFiles) {
  const p = D + '/' + f;
  if (!fs.existsSync(p)) continue;
  for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
    const i = line.indexOf('TOKENS_RESULT=');
    if (i < 0) continue;
    const o = JSON.parse(line.slice(i + 14));
    toks.set(o.exp, o.tokens);
  }
}
const readSlim = (s) => {
  for (const [name, gunzip] of [['p24-' + s + '.json.gz', true], ['p24-' + s + '.json', false]]) {
    const p = D + '/' + name;
    if (!fs.existsSync(p)) continue;
    const buf = fs.readFileSync(p);
    // 现行工具=每行一条记录（jsonl）；兼容早期整份数组一行的 .json
    return (gunzip ? zlib.gunzipSync(buf) : buf).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).flat();
  }
  throw new Error('缺 p24-' + s + '.json(.gz)（先在 182 跑 scripts/tmp-t315-p24.cjs）');
};

const rows = {};
for (const w of CONFIG.wins) {
  if (!toks.has(w.r2) || !toks.has(w.base)) throw new Error('缺逐票数据：' + w.name);
  const sigs = readSlim(w.s).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  const T = new Map(toks.get(w.r2).map((t) => [t.a, t]));
  const used = new Set();
  rows[w.key] = { w, sigs, rounds: [] };
  for (const s of sigs.filter((x) => x.ex)) {
    const t = T.get(s.a);
    if (!t) continue;
    const i = t.rounds.findIndex((r, k) => r.type === s.type && !used.has(s.a + '|' + k));
    if (i < 0) continue;
    used.add(s.a + '|' + i);
    const r = t.rounds[i];
    rows[w.key].rounds.push({ a: s.a, sym: s.sym || t.sym, at: s.at, type: s.type, pnl: r.pnl, roi: r.roi, cost: r.cost, tokenPnl: t.pnl, isFirst: i === 0, sig: s, basePnl: toks.get(w.base).find((b) => b.a === s.a)?.pnl ?? null });
  }
}

const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const wins = (r) => r.filter((x) => x.pnl > 1e-9).length;
const net = (r) => r.reduce((s, x) => s + x.pnl, 0);
const cost = (r) => r.reduce((s, x) => s + (x.cost || 0), 0);
const meanRoi = (r) => (r.length ? r.reduce((s, x) => s + x.roi, 0) / r.length : 0);
const pct = (a, b) => (b ? (a / b * 100).toFixed(1) : '0.0') + '%';
const cell = (r) => (r.length ? `${String(r.length).padStart(3)} 胜${(wins(r) / r.length * 100).toFixed(0).padStart(3)}% 均${meanRoi(r).toFixed(1).padStart(6)}% 净${f4(net(r)).padStart(8)} 大赢${String(r.filter((x) => x.roi >= 100).length).padStart(2)}` : '   0');
const line = (label, pred) => console.log(`  ${label.padEnd(22)} w1 ${cell(rows.w1.rounds.filter(pred))}｜w2 ${cell(rows.w2.rounds.filter(pred))}｜金狗 ${cell(rows.coll.rounds.filter(pred))}`);
const num = (v) => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
const get = (x, k) => num(x.sig.tf[k]);
const bandTable = (title, getv, edges, labels) => {
  console.log('\n' + title);
  labels.forEach((lab, i) => line(lab, (x) => { const v = getv(x); return v != null && v >= edges[i] && v < edges[i + 1]; }));
};

console.log('━━ A. 三窗总表与腿级归因（基线 = 注册表缺省激活；r2 = 加 early_liquidity_entry）');
for (const k of ['coll', 'w1', 'w2']) {
  const { w, sigs, rounds } = rows[k];
  const B = toks.get(w.base), R = toks.get(w.r2);
  const p24a = new Set(rounds.map((x) => x.a));
  const first = R.filter((t) => p24a.has(t.a) && rounds.some((x) => x.a === t.a && x.isFirst));
  const inc = first.filter((t) => !B.some((b) => b.a === t.a));
  const re = first.filter((t) => B.some((b) => b.a === t.a));
  const noP = R.filter((t) => !p24a.has(t.a));
  const same = noP.filter((t) => B.some((b) => b.a === t.a && Math.abs(b.pnl - t.pnl) < 1e-9)).length;
  console.log(`【${w.name}】基线 ${w.base.slice(0, 8)}：${B.length} 票 胜${wins(B)} 净${f4(net(B))} B → r2 ${w.r2.slice(0, 8)}：${R.length} 票 胜${wins(R)}（${pct(wins(R), R.length)}） 净${f4(net(R))} B（Δ ${f4(net(R) - net(B))} B）`);
  console.log(`  P24 信号 ${sigs.length} 条｜成交 ${sigs.filter((x) => x.ex).length}｜P24 回合 ${rounds.length}：胜 ${wins(rounds)}（${pct(wins(rounds), rounds.length)}）净 ${f4(net(rounds))} B｜成本 ${cost(rounds).toFixed(1)} B｜均 ROI ${meanRoi(rounds).toFixed(1)}%`);
  console.log(`  P24 首买 ${first.length} 票｜其中基线没买过（纯增量）${inc.length} 票 胜${wins(inc)} 净${f4(net(inc))} B｜基线已买被 P24 提前买走 ${re.length} 票（更好 ${re.filter((t) => t.pnl > B.find((b) => b.a === t.a).pnl + 1e-9).length} / 更差 ${re.filter((t) => t.pnl < B.find((b) => b.a === t.a).pnl - 1e-9).length}）`);
  console.log(`  现行腿自己的票（不含 P24 回合）${noP.length} 票，与基线逐票逐位相同 ${same}｜基线有而 r2 没有 ${B.filter((b) => !R.some((t) => t.a === b.a)).length}`);
  if (k === 'coll') console.log(`  金狗 ${CONFIG.goldenSetSize}：P24 买到 ${p24a.size}｜其它腿买到 ${noP.length}｜未买 ${CONFIG.goldenSetSize - R.length}`);
}

console.log('\n━━ B. 尾部依赖（P24 回合）');
for (const k of ['coll', 'w1', 'w2']) {
  const r = rows[k].rounds, big = r.filter((x) => x.roi >= 100), rest = r.filter((x) => x.roi < 100);
  console.log(`  ${k.padEnd(4)} ${r.length} 回合 净 ${f4(net(r))} B｜ROI≥100% 的 ${big.length} 回合 ${f4(net(big))} B｜其余 ${rest.length} 回合 ${f4(net(rest))} B｜成本收益率 ${(net(r) / Math.max(1e-9, cost(r)) * 100).toFixed(1)}%`);
}

console.log('\n━━ C. 因子门「照算不拦」留痕（fc.computed.arms = 正常全臂链会命中的臂；只看走全豁免的 early_liquidity_entry 回合）');
for (const k of ['coll', 'w1', 'w2']) {
  const leg = rows[k].rounds.filter((x) => x.type === 'early_liquidity_entry' && x.sig.fc && x.sig.fc.computed && x.sig.fc.status === 'policy_pass');
  if (!leg.length) { console.log(`  ${k}：无全豁免回合（policy 不是全豁免）`); continue; }
  const arms = (x) => (x.sig.fc.computed && Array.isArray(x.sig.fc.computed.arms)) ? x.sig.fc.computed.arms : [];
  const hit = leg.filter((x) => arms(x).length), clean = leg.filter((x) => !arms(x).length);
  console.log(`  ${k}：命中≥1 臂 ${cell(hit)}｜一臂未命中 ${cell(clean)}`);
  const m = new Map();
  for (const x of hit) for (const a of arms(x)) { if (!m.has(a)) m.set(a, []); m.get(a).push(x); }
  console.log('    ' + [...m].sort((a, b) => b[1].length - a[1].length).map(([a, l]) => `${a} ${l.length}:${(meanRoi(l)).toFixed(1)}%/${f4(net(l))}`).join('；'));
}

console.log('\n━━ D. 买点四键分档（fire 时刻）');
const share = (x) => { const v = get(x, 'launchBigBuySharePct'); return v != null ? v : num(x.sig.snap && x.sig.snap.launchBigBuySharePct); };
bandTable('涨幅 currentVsLaunchPct（判据下限 60）', (x) => get(x, 'currentVsLaunchPct'), [60, 70, 80, 100, 150, 250, Infinity], ['60~70', '70~80', '80~100', '100~150', '150~250', '≥250']);
bandTable('票龄 tokenAgeSec（判据下限 5 秒）', (x) => get(x, 'tokenAgeSec'), [5, 6, 8, 10, 15, 30, Infinity], ['5~6s', '6~8s', '8~10s', '10~15s', '15~30s', '≥30s']);
bandTable('大户买额占比 launchBigBuySharePct（判据下限 30）', share, [30, 40, 50, 70, 90, Infinity], ['30~40', '40~50', '50~70', '70~90', '≥90']);
bandTable('累计买额 buyVolumeBnb（判据下限 1）', (x) => get(x, 'buyVolumeBnb'), [1, 1.5, 2, 3, 5, 10, Infinity], ['1~1.5', '1.5~2', '2~3', '3~5', '5~10', '≥10']);

console.log('\n━━ E. 两条亏损标记（两窗同向）：做市块密度 bundleBlockDensityPct（null=买入块<4）与买前 30s 成交额 actTotalBnb30s');
const dens = (x) => get(x, 'bundleBlockDensityPct'), a30 = (x) => get(x, 'actTotalBnb30s');
// 标记线：密度 ≥60（=5 个买入块里 3 个及以上是做市块；50~60 是灰区只有个位数回合）；买前 30s 成交额 ≥4.56 B
const A = (x) => dens(x) != null && dens(x) >= 60, Bm = (x) => a30(x) != null && a30(x) >= 4.56;
line('密度 null', (x) => dens(x) == null);
for (const [lo, hi, lab] of [[0, 25.001, '(0,25]'], [25.001, 50.001, '(25,50]'], [50.001, 60, '(50,60)'], [60, Infinity, '≥60']]) line('密度 ' + lab, (x) => dens(x) != null && dens(x) >= lo && dens(x) < hi);
line('act30 <4.56', (x) => a30(x) != null && a30(x) < 4.56); line('act30 ≥4.56', Bm);
line('两者都命中', (x) => A(x) && Bm(x));
line('并集（任一命中）', (x) => A(x) || Bm(x)); line('其余（都不命中）', (x) => !A(x) && !Bm(x));
for (const k of ['w1', 'w2']) {
  const rest = rows[k].rounds.filter((x) => !A(x) && !Bm(x)), base = toks.get(rows[k].w.base);
  const bc = base.reduce((s, t) => s + t.rounds.reduce((u, r) => u + (r.cost || 0), 0), 0);
  console.log(`  ${k}：其余 ${rest.length} 回合 成本 ${cost(rest).toFixed(1)} B 成本收益率 ${(net(rest) / Math.max(1e-9, cost(rest)) * 100).toFixed(1)}%｜新腿全部 ${rows[k].rounds.length} 回合 ${(net(rows[k].rounds) / Math.max(1e-9, cost(rows[k].rounds)) * 100).toFixed(1)}%｜基线现行腿回合 成本 ${bc.toFixed(1)} B 成本收益率 ${(net(base) / Math.max(1e-9, bc) * 100).toFixed(1)}%`);
}
console.log('  其余回合内部（确认不是某一维的影子）：');
for (const [alo, ahi] of [[5, 6], [6, 8], [8, 15], [15, Infinity]]) line(`  龄${alo}~${ahi === Infinity ? '∞' : ahi}s`, (x) => !A(x) && !Bm(x) && get(x, 'tokenAgeSec') >= alo && get(x, 'tokenAgeSec') < ahi);
for (const [slo, shi] of [[30, 50], [50, 70], [70, 90], [90, Infinity]]) line(`  占比${slo}~${shi === Infinity ? '100' : shi}`, (x) => !A(x) && !Bm(x) && share(x) >= slo && share(x) < shi);

// ── F. fire 因子与回合 ROI 的秩相关（两窗各算）──
const rank = (arr) => { const idx = arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]); const r = new Array(arr.length); idx.forEach(([, i], j) => { r[i] = j; }); return r; };
const spearman = (a, b) => { const ra = rank(a), rb = rank(b), n = a.length; if (n < 10) return NaN; let s = 0; for (let i = 0; i < n; i++) s += (ra[i] - rb[i]) ** 2; return 1 - 6 * s / (n * (n * n - 1)); };
const res = [];
for (const k of [...new Set([...rows.w1.rounds, ...rows.w2.rounds].flatMap((x) => Object.keys(x.sig.tf)))]) {
  const p1 = rows.w1.rounds.map((x) => [get(x, k), x.roi]).filter((p) => p[0] != null), p2 = rows.w2.rounds.map((x) => [get(x, k), x.roi]).filter((p) => p[0] != null);
  if (p1.length < rows.w1.rounds.length * 0.5 || p2.length < rows.w2.rounds.length * 0.5) continue;
  res.push({ k, s1: spearman(p1.map((p) => p[0]), p1.map((p) => p[1])), s2: spearman(p2.map((p) => p[0]), p2.map((p) => p[1])) });
}
const ok = res.filter((x) => x.s1 * x.s2 > 0).sort((a, b) => Math.min(Math.abs(b.s1), Math.abs(b.s2)) - Math.min(Math.abs(a.s1), Math.abs(a.s2)));
console.log(`\n━━ F. fire 因子与回合 ROI 的秩相关（w1 / w2 各算；覆盖率≥50% 的 ${res.length} 个因子，同号 ${ok.length} 个——多重比较下同号≠可靠，只作线索）`);
console.log('  正相关（越大越好）前 15：' + ok.filter((x) => x.s1 > 0).slice(0, 15).map((x) => `${x.k} ${x.s1.toFixed(2)}/${x.s2.toFixed(2)}`).join('；'));
console.log('  负相关（越小越好）前 15：' + ok.filter((x) => x.s1 < 0).slice(0, 15).map((x) => `${x.k} ${x.s1.toFixed(2)}/${x.s2.toFixed(2)}`).join('；'));

if (FEAT) {
  const e = EDGES && EDGES.length ? EDGES : [0.2, 0.4, 0.6, 0.8].map((p) => { const v = [...rows.w1.rounds, ...rows.w2.rounds].map((x) => get(x, FEAT)).filter((q) => q != null).sort((a, b) => a - b); return v[Math.min(v.length - 1, Math.floor(p * v.length))]; });
  bandTable(`\n━ 自定义分档 ${FEAT}（桶界 ${e.map((v) => v.toFixed(3)).join(' / ')}）`, (x) => get(x, FEAT), [-Infinity, ...e, Infinity],
    e.map((v, i) => (i === 0 ? `<${v.toFixed(3)}` : `${e[i - 1].toFixed(3)}~${v.toFixed(3)}`)).concat([`≥${e[e.length - 1].toFixed(3)}`]));
}
