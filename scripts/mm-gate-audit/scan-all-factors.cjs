// 全面因子过滤扫描（做市币）：四窗成交回合，扫所有 fire 因子键的单侧区间，
// 找「≥3 窗同向亏损」的候选（死单区间）。只读静态、只定方向，落地须引擎 A/B。
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const DIR = process.env.MM_AUDIT_DIR || 'logs/mm-audit-w4';
const WINS = ['w1', 'w2', 'w3', 'w4'];
const TYPE = 'market_maker_regular_pit';
const MINN = Number(process.env.MINN || 3);       // 每窗最少回合
const MINWIN = Number(process.env.MINWIN || 3);   // 至少几窗同向亏
const MINLOSS = Number(process.env.MINLOSS || 0.3); // 合计亏线（B）
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const data = {}; for (const w of WINS) data[w] = load(w);
const pick = (w) => data[w].filter((r) => r.type === TYPE && r.exec && Number.isFinite(r.pnl) && r.tf);
const R = {}; for (const w of WINS) R[w] = pick(w);
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const f2 = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);
const q = (a, p) => { const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(p * b.length))]; };
// 因子键：覆盖 ≥70% 回合、数值、值种类 ≥6
const allRows = WINS.flatMap((w) => R[w]);
const keys = Object.keys(allRows[0].tf).filter((k) => {
  const vals = allRows.map((r) => r.tf[k]).filter((x) => typeof x === 'number' && Number.isFinite(x));
  return vals.length >= 0.7 * allRows.length && new Set(vals).size >= 6;
});
const out = [];
for (const k of keys) {
  const vals = allRows.map((r) => r.tf[k]).filter((x) => typeof x === 'number' && Number.isFinite(x));
  const ths = []; for (let p = 0.1; p <= 0.901; p += 0.1) { const t = q(vals, p); if (!ths.includes(t)) ths.push(t); }
  for (const side of ['low', 'high']) for (const t of ths) {
    const stat = (rows) => {
      const sub = rows.filter((r) => { const v = r.tf[k]; return typeof v === 'number' && Number.isFinite(v) && (side === 'low' ? v <= t : v >= t); });
      const rest = rows.filter((r) => !sub.includes(r));
      return { n: sub.length, s: sub.reduce((a, r) => a + r.pnl, 0), w: sub.filter((r) => r.pnl > 0).length, rn: rest.length, rs: rest.reduce((a, r) => a + r.pnl, 0) };
    };
    const st = {}; for (const w of WINS) st[w] = stat(R[w]);
    const neg = WINS.filter((w) => st[w].n >= MINN && st[w].s < 0);
    const tot = WINS.reduce((a, w) => a + st[w].s, 0);
    if (neg.length >= MINWIN && tot <= -MINLOSS) {
      // 死单占比（该区间内 max600<20% 的比例）+ 大涨占比
      const subAll = WINS.flatMap((w) => R[w].filter((r) => { const v = r.tf[k]; return typeof v === 'number' && Number.isFinite(v) && (side === 'low' ? v <= t : v >= t); }));
      const dead = subAll.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 < 20).length;
      const big = subAll.filter((r) => r.oc && r.oc.max600 != null && r.oc.max600 >= 100).length;
      out.push({ k, side, t, neg, tot, dead, big, n: subAll.length, st });
    }
  }
}
out.sort((x, y) => x.tot - y.tot);
console.log(`做市币四窗成交回合：${WINS.map((w) => `${w}=${R[w].length}`).join(' ')}｜因子键 ${keys.length} 个｜候选 ${out.length} 条（≥${MINWIN} 窗同向亏、合计 ≤${MINLOSS} B）`);
for (const o of out.slice(0, Number(process.env.TOP || 60))) {
  const sw = WINS.map((w) => `${w}:${o.st[w].n}/${f4(o.st[w].s)}`).join(' ');
  console.log(`${o.k.padEnd(30)} ${o.side === 'low' ? '≤' : '≥'}${String(o.t).slice(0, 10).padStart(10)} 合计${f4(o.tot)} 死单${o.dead}/大涨${o.big}/n${o.n}  ${sw}`);
}
