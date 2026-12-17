const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const DIR = process.env.MM_AUDIT_DIR || 'logs/mm-audit-w4';
const WINS = ['w1', 'w2', 'w3', 'w4'];
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const TYPE = 'market_maker_regular_pit';
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
for (const w of WINS) {
  const rows = load(w).filter((r) => r.type === TYPE && r.exec && Number.isFinite(r.pnl) && r.tf);
  const pp = rows.filter((r) => r.tf.postPeakLiqPct != null && r.tf.postPeakLiqPct <= 15);
  const mb = rows.filter((r) => r.tf.maxBlockBuyBnb != null && r.tf.maxBlockBuyBnb >= 1.41);
  const both = rows.filter((r) => r.tf.postPeakLiqPct != null && r.tf.postPeakLiqPct <= 15 && r.tf.maxBlockBuyBnb != null && r.tf.maxBlockBuyBnb >= 1.41);
  console.log(`\n=== ${w}（做市成交 ${rows.length} 回合）===`);
  console.log(`  postPeakLiqPct≤15 命中 ${pp.length} 回合 Σ ${f4(pp.reduce((s,r)=>s+r.pnl,0))}`);
  for (const r of pp.sort((a,b)=>a.pnl-b.pnl)) {
    const mx = r.oc && r.oc.max600 != null ? r.oc.max600.toFixed(0)+'%' : '-';
    console.log(`    ${String(r.sym).padEnd(14)} pnl=${f4(r.pnl)} max600=${mx} pp=${r.tf.postPeakLiqPct} maxBlock=${r.tf.maxBlockBuyBnb}`);
  }
}
