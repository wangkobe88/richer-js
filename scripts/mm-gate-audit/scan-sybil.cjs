// sybilClusterHolderCircPct 深入：四窗分布 + 阈值扫描
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const DIR = process.env.MM_AUDIT_DIR || 'logs/mm-audit-w4';
const WINS = ['w1', 'w2', 'w3', 'w4'];
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const TYPE = 'market_maker_regular_pit';
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const med = (a) => { a.sort((x,y)=>x-y); return a[Math.floor((a.length-1)/2)]; };
// 四窗合并 + 分窗
const rows = WINS.flatMap((w) => load(w).filter((r) => r.type === TYPE && r.exec && Number.isFinite(r.pnl) && r.tf).map((r) => ({ ...r, win: w })));
const key = 'sybilClusterHolderCircPct';
console.log('=== sybilClusterHolderCircPct 四窗分布（死单<20% vs 大涨>=100%）===');
for (const w of WINS) {
  const rw = rows.filter((r) => r.win === w);
  const dead = rw.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 < 20).map((r) => r.tf[key]).filter((x) => Number.isFinite(x));
  const big = rw.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 >= 100).map((r) => r.tf[key]).filter((x) => Number.isFinite(x));
  console.log(`${w}: 死单中位=${dead.length?med([...dead]).toFixed(1):'-'}(${dead.length}张) 大涨中位=${big.length?med([...big]).toFixed(1):'-'}(${big.length}张)`);
}
console.log('\n=== 阈值扫描（四窗合并，sybil >= 阈值）===');
for (const t of [5, 10, 15, 20, 25, 30, 35]) {
  const hit = rows.filter((r) => Number.isFinite(r.tf[key]) && r.tf[key] >= t);
  const dead = hit.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 < 20);
  const big = hit.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 >= 100);
  const tot = hit.reduce((s, r) => s + r.pnl, 0);
  const dist = WINS.map((w) => `${w}:${hit.filter((r) => r.win === w).length}`).join(' ');
  console.log(`>=${String(t).padStart(2)}: 命中${String(hit.length).padStart(3)} 死单${String(dead.length).padStart(2)} 大涨${String(big.length).padStart(2)} 合计${f4(tot)}  ${dist}`);
}
