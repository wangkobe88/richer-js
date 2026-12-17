// 稳健性：极端尾部「死单纯度」在不同 N 下是否稳定（N=5/8/12/16）
const fs = require('fs');
const zlib = require('zlib');
const path = require('path');
const DIR = process.env.MM_AUDIT_DIR || 'logs/mm-audit-w4';
const WINS = ['w1', 'w2', 'w3', 'w4'];
const load = (w) => zlib.gunzipSync(fs.readFileSync(path.join(DIR, `audit-${w}.jsonl.gz`))).toString().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const TYPE = 'market_maker_regular_pit';
const rows = WINS.flatMap((w) => load(w).filter((r) => r.type === TYPE && r.exec && Number.isFinite(r.pnl) && r.tf));
const dead = (r) => r.oc && r.oc.max600 != null && r.oc.max600 < 20;
const big = (r) => r.oc && r.oc.max600 != null && r.oc.max600 >= 100;
const keys = ['firstPrice', 'chg60Pct', 'chg300Pct', 'earlyReturn', 'maxTickGapSec', 'freshWalletHoldPct', 'holderTrendHolderCountUp', 'idleSecSinceLastTick', 'currentVsLaunchPct', 'postPeakLiqPct'];
console.log('各因子在「极端高」尾部，不同 N 下的 死单/大涨 数：');
for (const k of keys) {
  const withV = rows.filter((r) => Number.isFinite(r.tf[k]));
  if (withV.length < 30) { console.log(`  ${k}: 样本不足`); continue; }
  const hi = [...withV].sort((a, b) => b.tf[k] - a.tf[k]); // 极端高
  const lo = [...withV].sort((a, b) => a.tf[k] - b.tf[k]); // 极端低
  let line = `  ${k.padEnd(26)}`;
  for (const N of [5, 8, 12, 16]) {
    const g = hi.slice(0, N);
    line += ` 高N${String(N).padStart(2)}=${g.filter(dead).length}/${g.filter(big).length}`;
  }
  console.log(line);
  line = `  ${''.padEnd(26)}`;
  for (const N of [5, 8, 12, 16]) {
    const g = lo.slice(0, N);
    line += ` 低N${String(N).padStart(2)}=${g.filter(dead).length}/${g.filter(big).length}`;
  }
  console.log(line);
}
