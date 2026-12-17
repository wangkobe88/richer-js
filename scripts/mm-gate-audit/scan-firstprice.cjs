const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const DIR = process.env.MM_AUDIT_DIR || 'logs/mm-audit-w4';
const WINS = ['w1', 'w2', 'w3', 'w4'];
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const TYPE = 'market_maker_regular_pit';
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const rows = WINS.flatMap((w) => load(w).filter((r) => r.type === TYPE && r.exec && Number.isFinite(r.pnl) && r.tf).map((r) => ({ ...r, win: w })));
const withFp = rows.filter((r) => Number.isFinite(r.tf.firstPrice));
const sorted = [...withFp].sort((a, b) => b.tf.firstPrice - a.tf.firstPrice);
console.log('firstPrice 最高的 12 张做市成交票：');
for (const r of sorted.slice(0, 12)) {
  const mx = r.oc && r.oc.max600 != null ? r.oc.max600.toFixed(0) + '%' : '-';
  const fp = r.tf.firstPrice, lp = r.tf.launchPrice, cp = r.tf.collectionPrice;
  console.log(`  ${String(r.sym).padEnd(14)} ${r.win} firstPrice=${fp} launch=${lp} collection=${cp} pnl=${f4(r.pnl)} max600=${mx} curVsLaunch=${r.tf.currentVsLaunchPct}`);
}
console.log('\nfirstPrice 分布（分位）:');
const vals = sorted.map((r) => r.tf.firstPrice);
for (const p of [0.5, 0.7, 0.8, 0.9, 0.95, 1.0]) {
  console.log(`  p${p*100} = ${vals[Math.floor(p*(vals.length-1))]}`);
}
// 阈值扫描：firstPrice >= 阈值的票，死单/大涨/pnl
console.log('\n阈值扫描（firstPrice >= 阈值，四窗合并）:');
for (const t of [3e-6, 4e-6, 5e-6, 6e-6, 8e-6, 1e-5]) {
  const hit = withFp.filter((r) => r.tf.firstPrice >= t);
  const d = hit.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 < 20).length;
  const b = hit.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 >= 100).length;
  const tot = hit.reduce((s, r) => s + r.pnl, 0);
  const dist = WINS.map((w) => `${w}:${hit.filter((r) => r.win === w).length}`).join(' ');
  console.log(`  >=${t}: 命中${hit.length} 死单${d} 大涨${b} 合计${f4(tot)}  ${dist}`);
}
