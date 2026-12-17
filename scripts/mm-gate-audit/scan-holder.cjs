// holder/持仓 46 键的「死单 vs 大涨」区分度（AUC）+ 方向
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const DIR = process.env.MM_AUDIT_DIR || 'logs/mm-audit-w4';
const WINS = ['w1', 'w2', 'w3', 'w4'];
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const TYPE = 'market_maker_regular_pit';
const rows = WINS.flatMap((w) => load(w).filter((r) => r.type === TYPE && r.exec && Number.isFinite(r.pnl) && r.tf));
const dead = rows.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 < 20);
const big = rows.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 >= 100);
const med = (a) => { a.sort((x,y)=>x-y); return a[Math.floor((a.length-1)/2)]; };
const keys = [...new Set(rows.flatMap((r) => Object.keys(r.tf).filter((k) => /hold|circ|supply|top1|top2/i.test(k))))];
const out = [];
for (const k of keys) {
  const dv = dead.map((r) => r.tf[k]).filter((x) => typeof x === 'number' && Number.isFinite(x));
  const bv = big.map((r) => r.tf[k]).filter((x) => typeof x === 'number' && Number.isFinite(x));
  if (dv.length < 5 || bv.length < 3) continue;
  // AUC：死单键值 vs 大涨键值
  let gt = 0, tot = 0;
  for (const d of dv) for (const b of bv) { tot++; if (d > b) gt++; else if (d === b) gt += 0.5; }
  const auc = tot ? gt / tot : 0.5;
  out.push({ k, auc, dm: med([...dv]), bm: med([...bv]), dn: dv.length, bn: bv.length });
}
out.sort((a, b) => Math.abs(b.auc - 0.5) - Math.abs(a.auc - 0.5));
console.log(`做市币四窗：死单 ${dead.length} / 大涨 ${big.length} 回合\n`);
console.log('因子'.padEnd(36) + 'AUC'.padStart(6) + '死单中位'.padStart(12) + '大涨中位'.padStart(12) + '方向');
for (const o of out.slice(0, 40)) {
  const dir = o.auc > 0.55 ? '死单偏高' : o.auc < 0.45 ? '死单偏低' : '无区分';
  console.log(o.k.padEnd(36) + o.auc.toFixed(2).padStart(6) + String(o.dm).slice(0,10).padStart(12) + String(o.bm).slice(0,10).padStart(12) + '  ' + dir);
}
