// t20：T313 窗口对拍逐票比较（本地零 DB）——读 tmp-t313-tokens.cjs 的输出（TOKENS_RESULT 行），基线 vs A 臂逐窗比较
// 用法：node scripts/mm-shape-study/t20-ab-windows.cjs <tokens 输出文件> <基线expId前8> <A臂expId前8> [<基线2> <A臂2>]
const fs = require('fs');
const path = require('path');
const L = require('./lib.cjs');
const OUT = path.join(L.DATA_DIR, 'out');
const MM = 'market_maker_rhythm_pit';
const SNarr = JSON.parse(fs.readFileSync(path.join(OUT, 'snap-new.json')));
const SN = new Map(SNarr.map((f) => [f.addr, f]));
const lines = fs.readFileSync(process.argv[2], 'utf8').split('\n').filter((l) => l.startsWith('TOKENS_RESULT='));
const all = lines.map((l) => JSON.parse(l.slice('TOKENS_RESULT='.length)));
const byPrefix = (p) => { const r = all.find((x) => x.exp.startsWith(p)); if (!r) throw new Error('缺实验 ' + p); return r; };
const WINDOWS = [
  ['2026-12-05T03:19:14Z', '2026-12-06T15:19:14Z'],
  ['2026-12-06T15:19:14Z', '2026-12-08T03:19:14Z'],
];
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const sum = (a) => a.reduce((s, x) => s + x, 0);
const groupBy = (arr, k) => arr.reduce((h, x) => { const key = k(x); (h[key] = h[key] || []).push(x); return h; }, {});

const args = process.argv.slice(2);
const pairs = [];
for (let i = 1; i + 1 < args.length; i += 2) pairs.push([args[i], args[i + 1]]);
pairs.forEach(([b, a], wi) => {
  const B = byPrefix(b).tokens; const A = byPrefix(a).tokens;
  const [ws, we] = WINDOWS[wi] || WINDOWS[0];
  const bm = new Map(B.map((t) => [t.a, t])); const am = new Map(A.map((t) => [t.a, t]));
  console.log(`\n━━━━ 窗 ${wi + 1}（${ws} ~ ${we}）：基线 ${b} 对 A 臂 ${a}`);
  console.log(`  基线：${B.length} 票｜胜 ${B.filter((t) => t.pnl > 0).length}｜净额 ${f4(sum(B.map((t) => t.pnl)))} B`);
  console.log(`  A 臂：${A.length} 票｜胜 ${A.filter((t) => t.pnl > 0).length}｜净额 ${f4(sum(A.map((t) => t.pnl)))} B｜Δ ${f4(sum(A.map((t) => t.pnl)) - sum(B.map((t) => t.pnl)))} B`);
  for (const [tag, T] of [['基线', B], ['A 臂', A]]) {
    const g = groupBy(T, (t) => t.firstType);
    console.log(`  ${tag} 按首买类型：` + Object.entries(g).sort((x, y) => sum(y[1].map((t) => t.pnl)) - sum(x[1].map((t) => t.pnl))).map(([k, v]) => `${k} ${v.length}票/${v.filter((t) => t.pnl > 0).length}胜/${f4(sum(v.map((t) => t.pnl)))}`).join(' ｜ '));
  }
  const common = [...bm.keys()].filter((k) => am.has(k));
  const onlyB = [...bm.keys()].filter((k) => !am.has(k));
  const onlyA = [...am.keys()].filter((k) => !bm.has(k));
  console.log(`  逐票：共有 ${common.length}（净额 基线 ${f4(sum(common.map((k) => bm.get(k).pnl)))} → A 臂 ${f4(sum(common.map((k) => am.get(k).pnl)))}）｜只在基线 ${onlyB.length}（基线净额 ${f4(sum(onlyB.map((k) => bm.get(k).pnl)))}）｜只在 A 臂 ${onlyA.length}（A 臂净额 ${f4(sum(onlyA.map((k) => am.get(k).pnl)))}）`);
  const changed = common.filter((k) => bm.get(k).firstType !== am.get(k).firstType || bm.get(k).firstAt !== am.get(k).firstAt);
  console.log(`  共有票里首买类型/时刻变了 ${changed.length} 张：` + changed.slice(0, 14).map((k) => `${am.get(k).sym || k.slice(0, 8)}(${bm.get(k).firstType.slice(0, 10)}→${am.get(k).firstType.slice(0, 10)},${f4(bm.get(k).pnl)}→${f4(am.get(k).pnl)})`).join(' / '));
  const mmA = A.filter((t) => t.firstType === MM);
  const mmB = B.filter((t) => t.firstType === MM);
  console.log(`  做市类型首买：基线 ${mmB.length} 票 ${mmB.filter((t) => t.pnl > 0).length} 胜 ${f4(sum(mmB.map((t) => t.pnl)))} B → A 臂 ${mmA.length} 票 ${mmA.filter((t) => t.pnl > 0).length} 胜 ${f4(sum(mmA.map((t) => t.pnl)))} B；逐票中位 ${mmA.length ? [...mmA].map((t) => t.pnl).sort((x, y) => x - y)[Math.floor(mmA.length / 2)].toFixed(4) : '—'}`);
  const buck = groupBy(mmA, (t) => { const m = (SN.get(t.a) || {}).mx; return m == null ? '快照外' : m >= 500 ? '最高≥500%' : m >= 200 ? '200~500%' : m >= 100 ? '100~200%' : m >= 50 ? '50~100%' : '<50%'; });
  console.log('  A 臂做市票按最高涨幅分桶：' + Object.entries(buck).map(([k, v]) => `${k} ${v.length}票/${v.filter((t) => t.pnl > 0).length}胜/${f4(sum(v.map((t) => t.pnl)))}`).join(' ｜ '));
  const gold = SNarr.filter((f) => f.mx >= 500 && Date.parse(ws) <= f.bornMs && f.bornMs < Date.parse(we));
  const gb = gold.filter((f) => bm.has(f.addr)); const ga = gold.filter((f) => am.has(f.addr)); const gam = gold.filter((f) => am.has(f.addr) && am.get(f.addr).firstType === MM);
  console.log(`  窗内金狗（快照最高涨幅 ≥500%）${gold.length} 只：基线买到 ${gb.length}｜A 臂买到 ${ga.length}（其中做市类型首买 ${gam.length}）｜两边都买 ${gold.filter((f) => bm.has(f.addr) && am.has(f.addr)).length}｜只基线 ${gold.filter((f) => bm.has(f.addr) && !am.has(f.addr)).map((f) => (bm.get(f.addr).sym || '')).join(',')}｜只 A 臂 ${gold.filter((f) => !bm.has(f.addr) && am.has(f.addr)).map((f) => (am.get(f.addr).sym || '')).join(',')}`);
  const worst = [...A].sort((x, y) => x.pnl - y.pnl).slice(0, 8);
  console.log('  A 臂最差 8 票：' + worst.map((t) => `${t.sym || t.a.slice(0, 8)}[${t.firstType.slice(0, 10)}] ${t.pnl.toFixed(4)}`).join(' / '));
  const best = [...A].sort((x, y) => y.pnl - x.pnl).slice(0, 6);
  console.log('  A 臂最好 6 票：' + best.map((t) => `${t.sym || t.a.slice(0, 8)}[${t.firstType.slice(0, 10)}] +${t.pnl.toFixed(4)}`).join(' / '));
});
