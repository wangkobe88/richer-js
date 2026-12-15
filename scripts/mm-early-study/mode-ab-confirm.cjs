'use strict';
// T319 续二 只读诊断（182 跑）：早买臂相对同代码基线的票级差异，按「早买腿与普通做市腿的互相影响模式」分桶并计票级盈亏。
//   A1 早买成交并持有 ∧ 基线做市腿被门拒/无信号 → 早买绕过了确认腿的门（第一轮：确认帧没补门）
//   A2 早买成交→前提离场 ∧ 基线做市腿被拒/无信号 → 早买尝试的纯成本
//   B  早买被门拒 ∧ 基线做市腿成交 → 早买信号占冷却吞掉了确认腿的买点（第一轮）
//   C  早买→前提离场 ∧ 基线做市腿成交 → 记了回合买不回来（第一轮）
//   D  早买成交 ∧ 基线做市腿成交 → 同一批票的入场差（机制本身的收益）
//   F  其它（两边都没成交或有后续回合）
// 两边票级盈亏逐位相同的票不计（零差异）。
// 用法：node scripts/mm-early-study/mode-ab-confirm.cjs <基线id> <实验臂id>
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../../config/.env') });
const ROOT = path.join(__dirname, '..', '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const { ExperimentStatsService } = require(path.join(ROOT, 'src/web/services/ExperimentStatsService'));
const [baseId, armId] = process.argv.slice(2);
let db;
const TYPE = 'mm_early_confirm', REG = 'market_maker_regular_pit';
const EPS = 1e-9;
const sgn = (x, n = 4) => (x >= 0 ? '+' : '') + x.toFixed(n);
async function fetchAll(fn) { const out = []; let from = 0; for (;;) { const { data, error } = await fn(from); if (error) throw new Error(error.message); out.push(...(data || [])); if (!data || data.length < 1000) break; from += data.length; } return out; }
async function load(id) {
  const trades = await fetchAll((from) => db.from('trades').select('*').eq('experiment_id', id).order('id', { ascending: true }).range(from, from + 999));
  const sigs = await fetchAll((from) => db.from('strategy_signals').select('id,token_address,token_symbol,action,executed,created_at,reason,metadata').eq('experiment_id', id).eq('action', 'buy').order('id', { ascending: true }).range(from, from + 999));
  const sells = await fetchAll((from) => db.from('strategy_signals').select('id,token_address,created_at,reason').eq('experiment_id', id).eq('action', 'sell').eq('executed', true).order('id', { ascending: true }).range(from, from + 999));
  return { trades, sigs, sells };
}
const typeOf = (s) => (s.metadata && s.metadata.pointType && s.metadata.pointType.type) || 'normal';
const prim = (s) => (s.metadata && s.metadata.gateLayer && s.metadata.gateLayer.primary && s.metadata.gateLayer.primary.code) || null;

(async () => {
  db = await dbManager.getClient();
  const svc = new ExperimentStatsService();
  const B = await load(baseId); const A = await load(armId);
  const pnlOf = (trades) => { const ok = trades.filter((t) => t.status === 'success' || t.trade_status === 'success'); const m = new Map(); for (const a of new Set(ok.map((t) => t.token_address))) { const o = svc.calculateTokenPnL(a, trades); m.set(a, o ? o.totalReceived + o.remainingCost - o.totalSpent : 0); } return m; };
  const bp = pnlOf(B.trades), ap = pnlOf(A.trades);
  // 该票第一笔已执行卖出信号的 reason（前提离场两种：未确认超时 / 确认帧门拒）
  const sellReason = (X, addr) => { const s = X.sells.filter((x) => x.token_address === addr).sort((x, y) => Date.parse(x.created_at) - Date.parse(y.created_at)); return s.length ? String(s[0].reason || '') : null; };
  const buckets = {};
  const add = (k, a, d, note) => { const b = buckets[k] || (buckets[k] = { n: 0, pnlA: 0, pnlB: 0, d: 0, winsA: 0, winsB: 0, notes: {} }); b.n++; b.pnlA += ap.get(a) || 0; b.pnlB += bp.get(a) || 0; b.d += d; if ((ap.get(a) || 0) > EPS) b.winsA++; if ((bp.get(a) || 0) > EPS) b.winsB++; b.notes[note] = (b.notes[note] || 0) + 1; };
  const tokens = new Set([...B.sigs.map((s) => s.token_address), ...A.sigs.map((s) => s.token_address), ...ap.keys(), ...bp.keys()]);
  for (const a of tokens) {
    const d = (ap.get(a) || 0) - (bp.get(a) || 0);
    if (Math.abs(d) <= EPS) continue;
    const eSig = A.sigs.find((s) => s.token_address === a && typeOf(s) === TYPE);
    const bSig = B.sigs.find((s) => s.token_address === a && typeOf(s) === REG);
    const aBought = eSig && eSig.executed;
    const bBought = bSig && bSig.executed;
    const firstSell = aBought ? (sellReason(A, a) || '') : '';
    const exited = /前提.*离场/.test(firstSell);
    if (aBought && !bBought) add(exited ? 'A2 早买成交→前提离场 ∧ 基线做市腿被拒/无信号' : 'A1 早买成交并持有 ∧ 基线做市腿被拒/无信号（确认帧没补门）', a, d, bSig ? '基线做市腿拒:' + prim(bSig) : '基线做市腿无信号');
    else if (aBought && bBought) add(exited ? 'C 早买→前提离场 ∧ 基线做市腿成交（买不回来）' : 'D 早买成交 ∧ 基线做市腿成交（同一批票入场差）', a, d, exited ? '' : '');
    else if (!aBought && bBought) add('B 早买被门拒 ∧ 基线做市腿成交（冷却吞掉买点）', a, d, eSig ? '早买拒:' + prim(eSig) : '早买无信号');
    else add('F 其它（两边都没成交或有后续回合）', a, d, '');
  }
  console.log(`━━ ${armId.slice(0, 8)} vs ${baseId.slice(0, 8)}`);
  let tot = 0;
  for (const [k, b] of Object.entries(buckets).sort()) { tot += b.d; console.log(`  ${k.padEnd(46)} ${String(b.n).padStart(3)} 票 ｜ 实验臂 Σ ${sgn(b.pnlA).padStart(8)}（胜 ${b.winsA}）｜ 基线 Σ ${sgn(b.pnlB).padStart(8)}（胜 ${b.winsB}）｜ Δ ${sgn(b.d)}`); }
  console.log(`  合计 Δ ${sgn(tot)}`);
  for (const [k, b] of Object.entries(buckets)) { const n = Object.entries(b.notes).filter(([x]) => x); if (n.length) console.log(`    ${k.slice(0, 2)} 明细：` + n.sort((x, y) => y[1] - x[1]).map(([x, c]) => `${x}×${c}`).join('，')); }
  process.exit(0);
})().catch((e) => { console.error('ERR', e.stack || e); process.exit(1); });
