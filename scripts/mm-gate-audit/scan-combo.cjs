// 组合过滤：actNewTraders≤13 / firstPrice≥3.96e-6 / postPeakLiqPct≤14.83 的交集效果
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const DIR = process.env.MM_AUDIT_DIR || 'logs/mm-audit-w4';
const WINS = ['w1', 'w2', 'w3', 'w4'];
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const TYPE = 'market_maker_regular_pit';
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const rows = WINS.flatMap((w) => load(w).filter((r) => r.type === TYPE && r.exec && Number.isFinite(r.pnl) && r.tf).map((r) => ({ ...r, win: w })));
const num = (r, k) => (typeof r.tf[k] === 'number' && Number.isFinite(r.tf[k]) ? r.tf[k] : null);
const A = (r) => { const v = num(r, 'actNewTraders'); return v != null && v <= 13; };
const B = (r) => { const v = num(r, 'firstPrice'); return v != null && v >= 3.96e-6; };
const C = (r) => { const v = num(r, 'postPeakLiqPct'); return v != null && v <= 14.83; };
const combos = [
  ['A actNewTraders≤13', A],
  ['B firstPrice≥3.96e-6', B],
  ['C postPeakLiqPct≤14.83', C],
  ['A∧B', (r) => A(r) && B(r)],
  ['A∧C', (r) => A(r) && C(r)],
  ['B∧C', (r) => B(r) && C(r)],
  ['A∧B∧C', (r) => A(r) && B(r) && C(r)],
];
console.log(`做市币四窗成交回合 ${rows.length} 个\n`);
console.log('组合'.padEnd(26) + '命中'.padStart(4) + '合计pnl'.padStart(10) + '死单'.padStart(5) + '大涨'.padStart(5) + '大涨pnl'.padStart(10) + ' 四窗命中分布');
for (const [name, fn] of combos) {
  const hit = rows.filter(fn);
  const dead = hit.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 < 20);
  const big = hit.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 >= 100);
  const tot = hit.reduce((s, r) => s + r.pnl, 0);
  const bigPnl = big.reduce((s, r) => s + r.pnl, 0);
  const dist = WINS.map((w) => `${w}:${hit.filter((r) => r.win === w).length}`).join(' ');
  console.log(name.padEnd(26) + String(hit.length).padStart(4) + f4(tot).padStart(10) + String(dead.length).padStart(5) + String(big.length).padStart(5) + f4(bigPnl).padStart(10) + '  ' + dist);
}
