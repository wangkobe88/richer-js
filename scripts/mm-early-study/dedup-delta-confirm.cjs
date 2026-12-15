'use strict';
/**
 * T319 续二 只读诊断（182 跑）：多窗口对拍 Δ 的跨窗口去重合计。
 * 金狗集合（190）与时间窗 w2 / w3 / w4 有重叠票——同一张票在多个窗口里各算一次 Δ，直接相加会重复计票。
 * 口径：每张票只计一次，取它在「窗口顺序」里第一次出现的那个窗口的 Δ（缺省顺序 = 参数给出的顺序）。
 * 用法：node dedup-delta.cjs <标签>=<基线id>:<实验臂id> [...]
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const ROOT = path.join(__dirname, '..', '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const { ExperimentStatsService } = require(path.join(ROOT, 'src/web/services/ExperimentStatsService'));
const EPS = 1e-9;
const sgn = (x, n = 4) => (x >= 0 ? '+' : '') + x.toFixed(n);
let db;   // 模块级函数（perToken / fetchAll）要用——须在模块作用域声明（写在 IIFE 里 = ReferenceError）
async function fetchAll(fn) { const out = []; let from = 0; for (;;) { const { data, error } = await fn(from); if (error) throw new Error(error.message); out.push(...(data || [])); if (!data || data.length < 1000) break; from += data.length; if (from > 400000) throw new Error('分页护栏'); } return out; }
async function perToken(expId, svc) {
  const trades = await fetchAll((from) => db.from('trades').select('*').eq('experiment_id', expId).order('id', { ascending: true }).range(from, from + 999));
  const ok = trades.filter((t) => t.status === 'success' || t.trade_status === 'success');
  const m = new Map();
  for (const a of new Set(ok.map((t) => t.token_address))) { const o = svc.calculateTokenPnL(a, trades); m.set(a, o ? o.totalReceived + o.remainingCost - o.totalSpent : 0); }
  return m;
}
(async () => {
  db = await dbManager.getClient(); const svc = new ExperimentStatsService();
  const firstWindow = new Map();   // token → { label, d }
  const stat = [];
  for (const spec of process.argv.slice(2)) {
    const [label, rest] = spec.split('='); const [baseId, armId] = rest.split(':');
    const B = await perToken(baseId, svc); const A = await perToken(armId, svc);
    const tokens = new Set([...A.keys(), ...B.keys()]);
    let sum = 0, dupD = 0, dupN = 0, newN = 0;
    for (const a of tokens) {
      const d = (A.get(a) || 0) - (B.get(a) || 0);
      sum += d;
      if (Math.abs(d) <= EPS) continue;
      if (firstWindow.has(a)) { dupN++; dupD += d; } else { firstWindow.set(a, { label, d }); newN++; }
    }
    stat.push({ label, sum, newN, dupN, dupD });
  }
  let dedup = 0; for (const { d } of firstWindow.values()) dedup += d;
  console.log('窗口 ｜ 窗内 Δ ｜ 有差异的票：首次出现 / 与前面窗口重复（重复票的 Δ）');
  for (const s of stat) console.log(`  ${s.label.padEnd(6)} ｜ ${sgn(s.sum).padStart(8)} B ｜ ${s.newN} / ${s.dupN}（${sgn(s.dupD)} B）`);
  console.log(`直接相加 ${sgn(stat.reduce((x, s) => x + s.sum, 0))} B ｜ 去重后（每票只计第一次出现的窗口）${sgn(dedup)} B ｜ 有差异的票去重后 ${firstWindow.size} 张（>0 ${[...firstWindow.values()].filter((x) => x.d > EPS).length} / <0 ${[...firstWindow.values()].filter((x) => x.d < -EPS).length}）`);
  process.exit(0);
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); });
