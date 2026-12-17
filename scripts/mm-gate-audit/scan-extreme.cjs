// 极端尾部过滤能力：每个因子的 top-N / bottom-N 票里，死单(<20%) vs 大涨(>=100%) 的纯度
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const DIR = process.env.MM_AUDIT_DIR || 'logs/mm-audit-w4';
const WINS = ['w1', 'w2', 'w3', 'w4'];
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const TYPE = 'market_maker_regular_pit';
const rows = WINS.flatMap((w) => load(w).filter((r) => r.type === TYPE && r.exec && Number.isFinite(r.pnl) && r.tf));
const N = Number(process.env.N || 8); // 极端尾部张数
const dead = (r) => r.oc && r.oc.max600 != null && r.oc.max600 < 20;
const big = (r) => r.oc && r.oc.max600 != null && r.oc.max600 >= 100;
const keys = [...new Set(rows.flatMap((r) => Object.keys(r.tf)))].filter((k) => {
  const vals = rows.map((r) => r.tf[k]).filter((x) => typeof x === 'number' && Number.isFinite(x));
  return vals.length >= 60;
});
const out = [];
for (const k of keys) {
  const withV = rows.filter((r) => typeof r.tf[k] === 'number' && Number.isFinite(r.tf[k]));
  if (withV.length < N * 2) continue;
  const sorted = [...withV].sort((a, b) => b.tf[k] - a.tf[k]); // 高 → 低
  const hi = sorted.slice(0, N);       // 极端高
  const lo = sorted.slice(-N);         // 极端低
  for (const [tag, g] of [['hi', hi], ['lo', lo]]) {
    const d = g.filter(dead).length, b = g.filter(big).length;
    out.push({ k, tag, d, b, n: g.length });
  }
}
// 找「极端尾部几乎纯死单（大涨≤1）」的因子
const pureDead = out.filter((o) => o.d >= Math.ceil(o.n * 0.6) && o.b <= 1).sort((a, b) => b.d - a.d);
console.log(`做市币四窗成交 ${rows.length} 回合｜极端尾部 N=${N}｜纯死单尾部（死单≥60% 且 大涨≤1）：${pureDead.length} 个\n`);
for (const o of pureDead.slice(0, 40)) {
  console.log(`${o.k.padEnd(34)} ${o.tag === 'hi' ? '极端高' : '极端低'} 死单${o.d}/${o.n} 大涨${o.b}`);
}
