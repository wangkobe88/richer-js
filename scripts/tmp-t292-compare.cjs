'use strict';
// T292 小集合对拍结果比对（一次性脚本；182 跑，只读零写库）：
//   两臂（base=改动前代码 / t292=两条臂激活）同集合同配置——逐票比成交与盈亏、列出只在一臂成交的票及新臂上的拒因。
// 用法：RICHER_ROOT=<工作树> node tmp-t292-compare.cjs <base实验id> <t292实验id> [清单.json]
const path = require('path'); const fs = require('fs');
const ROOT = process.env.RICHER_ROOT || '/home/ubuntu/richer-js';
require(path.join(ROOT, 'node_modules/dotenv')).config({ path: path.join(ROOT, 'config/.env') });
const [BASE, ARM, LIST] = process.argv.slice(2);
if (!BASE || !ARM) { console.error('用法：<base实验id> <t292实验id> [清单.json]'); process.exit(2); }
const lower = (s) => String(s || '').toLowerCase();
const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
const f4 = (x) => (x >= 0 ? '+' : '') + x.toFixed(4);
const pageAll = async (q) => { const out = []; let cur = null; for (;;) { let x = q(); if (cur) x = x.gt('id', cur); const r = await x; if (r.error) throw new Error(r.error.message); out.push(...r.data); if (r.data.length < 1000) break; cur = r.data[r.data.length - 1].id; } return out; };

(async () => {
  const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
  const db = dbManager.getClient();
  const meta = { sym: {}, legSec: {}, svf: {}, w: {} };
  if (LIST && fs.existsSync(LIST)) for (const t of JSON.parse(fs.readFileSync(LIST, 'utf8'))) { const a = lower(t.addr); meta.sym[a] = t.sym; meta.legSec[a] = t.legSec; meta.svf[a] = t.svf; meta.w[a] = t.w; }
  const exp = {};
  for (const [k, id] of [['base', BASE], ['arm', ARM]]) {
    const trades = await pageAll(() => db.from('trades').select('id, token_address, trade_direction, input_amount, output_amount, success, unit_price, created_at, executed_at').eq('experiment_id', id));
    const byTok = new Map();
    for (const t of trades) {
      if (t.success !== true && t.success !== 'true') continue;
      const a = lower(t.token_address); if (!byTok.has(a)) byTok.set(a, { buy: 0, sell: 0, buyN: 0, sellN: 0 });
      const o = byTok.get(a);
      if (t.trade_direction === 'buy') { o.buy += Number(t.input_amount); o.buyN++; } else if (t.trade_direction === 'sell') { o.sell += Number(t.output_amount); o.sellN++; }
    }
    const sigRaw = await pageAll(() => db.from('strategy_signals').select('id, token_address, token_symbol, executed, created_at, metadata').eq('experiment_id', id).eq('action', 'buy'));
    const sigs = sigRaw.map((s) => { const m = s.metadata || {}; const g = (code) => { const r = ((m.gateLayer && m.gateLayer.rows) || (m.factorCheck && m.factorCheck.gates) || []).find((x) => x && x.id === code); return r ? [r.hit, r.activated, r.blocked] : null; };
      return { id: s.id, token_address: s.token_address, token_symbol: s.token_symbol, executed: s.executed === true, created_at: s.created_at, er: m.execution_reason || null, es: m.execution_status || null, pt: m.pointType && m.pointType.type, ptVer: m.pointType && m.pointType.version, leg: m.signalGate && m.signalGate.legId, legSec: m.trendFactors && m.trendFactors.riseLegSec, svf: m.trendFactors && m.trendFactors.riseLegStartVsFirstPct, primary: m.gateLayer && m.gateLayer.primary, fpReason: m.factorCheck && m.factorCheck.reason, gShort: g('rise_leg_too_short'), gHigh: g('rise_leg_start_high') }; });
    exp[k] = { id, byTok, sigs };
  }
  const stat = (byTok) => { const rs = [...byTok.values()]; const buy = rs.reduce((s, o) => s + o.buy, 0); const sell = rs.reduce((s, o) => s + o.sell, 0); return { n: rs.length, buy, pnl: sell - buy, roi: buy > 0 ? (sell - buy) / buy * 100 : null, wins: rs.filter((o) => o.sell - o.buy > 1e-9).length, bigWin: rs.filter((o) => o.buy > 0 && (o.sell - o.buy) / o.buy >= 0.30).length, bigLoss: rs.filter((o) => o.buy > 0 && (o.sell - o.buy) / o.buy <= -0.10).length }; };
  const B = stat(exp.base.byTok); const A = stat(exp.arm.byTok);
  console.log(`\n━━━ T292 小集合对拍（base ${BASE.slice(0, 8)} = 改动前代码 577ddb7f；t292 ${ARM.slice(0, 8)} = 317f7d3f）━━━`);
  console.log(`  臂        成交票   投入 B      净额 B      ROI      胜       大赢≥+30%  大亏≤−10%   买信号行`);
  console.log(`  base      ${String(B.n).padStart(4)}    ${B.buy.toFixed(2).padStart(7)}   ${f4(B.pnl).padStart(9)}   ${B.roi.toFixed(2).padStart(6)}%   ${String(B.wins).padStart(3)}       ${String(B.bigWin).padStart(3)}         ${String(B.bigLoss).padStart(3)}        ${exp.base.sigs.length}`);
  console.log(`  t292      ${String(A.n).padStart(4)}    ${A.buy.toFixed(2).padStart(7)}   ${f4(A.pnl).padStart(9)}   ${A.roi.toFixed(2).padStart(6)}%   ${String(A.wins).padStart(3)}       ${String(A.bigWin).padStart(3)}         ${String(A.bigLoss).padStart(3)}        ${exp.arm.sigs.length}`);
  console.log(`  Δ（t292−base） 票 ${A.n - B.n}｜净额 ${f4(A.pnl - B.pnl)} B｜ROI ${(A.roi - B.roi).toFixed(2)}pt｜胜 ${A.wins - B.wins}`);
  const all = new Set([...exp.base.byTok.keys(), ...exp.arm.byTok.keys()]);
  const both = []; const baseOnly = []; const armOnly = [];
  for (const a of all) { const b = exp.base.byTok.get(a); const x = exp.arm.byTok.get(a); if (b && x) both.push(a); else if (b) baseOnly.push(a); else armOnly.push(a); }
  const pnlOf = (o) => o.sell - o.buy;
  const changed = both.filter((a) => Math.abs(pnlOf(exp.base.byTok.get(a)) - pnlOf(exp.arm.byTok.get(a))) > 1e-9);
  const same = both.filter((a) => Math.abs(pnlOf(exp.base.byTok.get(a)) - pnlOf(exp.arm.byTok.get(a))) <= 1e-9);
  console.log(`\n  两臂都成交 ${both.length} 张：盈亏逐位相同 ${same.length}｜不同 ${changed.length}`);
  for (const a of changed) console.log(`    ✗ 不同 ${meta.sym[a] || '?'} ${a.slice(0, 10)}…${a.slice(-4)}：base ${f4(pnlOf(exp.base.byTok.get(a)))} B（买 ${exp.base.byTok.get(a).buyN} 卖 ${exp.base.byTok.get(a).sellN}）→ t292 ${f4(pnlOf(exp.arm.byTok.get(a)))} B（买 ${exp.arm.byTok.get(a).buyN} 卖 ${exp.arm.byTok.get(a).sellN}）`);
  const sb = baseOnly.reduce((s, a) => s + pnlOf(exp.base.byTok.get(a)), 0);
  console.log(`\n  只在 base 成交（t292 不再买）${baseOnly.length} 张｜base 盈亏 Σ ${f4(sb)} B｜胜 ${baseOnly.filter((a) => pnlOf(exp.base.byTok.get(a)) > 1e-9).length}`);
  const byReason = {};
  for (const a of baseOnly) {
    const ss = exp.arm.sigs.filter((s) => lower(s.token_address) === a);
    const armRows = ss.filter((s) => s.er && String(s.er).startsWith('factor_gate_rise_leg')).sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)));
    const first = armRows[0] || ss.filter((s) => !s.executed).sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)))[0] || null;
    const code = first && first.er && String(first.er).startsWith('factor_gate_rise_leg') ? String(first.er).replace(/^factor_gate_/, '') : (first && first.er ? '其它：' + String(first.er) : (ss.length ? '(有信号行但无拒因)' : '(无买信号行)'));
    (byReason[code] = byReason[code] || []).push(a);
    const o = exp.base.byTok.get(a);
    console.log(`    ${String(meta.sym[a] || (first && first.token_symbol) || '?').padEnd(12).slice(0, 12)} ${a.slice(0, 10)}…${a.slice(-4)} ${meta.w[a] || '      '} 腿龄 ${String(first && first.legSec != null ? first.legSec : '-').padStart(6)}s 起点 ${String(first && first.svf != null ? first.svf : '-').padStart(7)}% base 盈亏 ${f4(pnlOf(o))} B｜t292 首拒：${first ? `${first.er || '-'}｜类型 ${first.pt || '-'}/${first.ptVer || '-'}｜腿 ${first.leg || '-'} @ ${String(first.created_at).slice(11, 23)}` : '-'}｜门行 hit/act/blk 腿龄 ${JSON.stringify(first && first.gShort)} 起点 ${JSON.stringify(first && first.gHigh)}｜新臂拒 ${armRows.length} 次`);
  }
  console.log('\n  按 t292 臂上的首拒因分组：');
  for (const [code, arr] of Object.entries(byReason)) { const s = arr.reduce((x, a) => x + pnlOf(exp.base.byTok.get(a)), 0); console.log(`    ${code.padEnd(34)} ${String(arr.length).padStart(3)} 张｜base 盈亏 Σ ${f4(s).padStart(9)} B｜胜 ${arr.filter((a) => pnlOf(exp.base.byTok.get(a)) > 1e-9).length}｜逐窗 ${['w1003', 'w1019', 'w1102'].map((w) => { const c = arr.filter((a) => meta.w[a] === w); return `${f4(c.reduce((x, a) => x + pnlOf(exp.base.byTok.get(a)), 0))}(${c.length})`; }).join(' ')}`); }
  // 三分法：只拦第一条（腿龄 <30s）≈ t292 臂盈亏 + 「仅被起点臂拦掉」的票在 base 的盈亏
  const onlyHigh = (byReason.rise_leg_start_high || []);
  const r1 = { pnl: A.pnl + onlyHigh.reduce((x, a) => x + pnlOf(exp.base.byTok.get(a)), 0), buy: A.buy + onlyHigh.length * 0.2, n: A.n + onlyHigh.length };
  console.log(`\n  三分法（逐票独立）：base ${B.n} 票 ${f4(B.pnl)} B / ${B.roi.toFixed(2)}% ｜ 只拦第一条（腿龄 <30s）≈ ${r1.n} 票 ${f4(r1.pnl)} B / ${(r1.pnl / r1.buy * 100).toFixed(2)}% ｜ 两条都拦 ${A.n} 票 ${f4(A.pnl)} B / ${A.roi.toFixed(2)}%`);
  const sa = armOnly.reduce((s, a) => s + pnlOf(exp.arm.byTok.get(a)), 0);
  console.log(`\n  只在 t292 成交 ${armOnly.length} 张｜Σ ${f4(sa)} B`);
  for (const a of armOnly) { const ss = exp.arm.sigs.filter((s) => lower(s.token_address) === a); console.log(`    ${a.slice(0, 10)}…${a.slice(-4)} t292 盈亏 ${f4(pnlOf(exp.arm.byTok.get(a)))} B｜t292 买信号 ${ss.length} 行${ss[0] ? `，${ss[0].executed ? '首行已执行' : '首行未执行'} ${ss[0].er || ''} 类型 ${ss[0].pt || '-'}` : ''}｜base 买信号 ${exp.base.sigs.filter((s) => lower(s.token_address) === a).length} 行`); }
  // base 里成交但 t292 里既没成交也没被新臂拒的票（异常面）
  for (const [code, arr] of Object.entries(byReason)) { const p = exp.base.byTok.get(arr[0]); }
  const none = Object.keys(meta.sym).filter((a) => !exp.base.byTok.has(a) && !exp.arm.byTok.has(a));
  console.log(`\n  清单里两臂都没成交的 ${none.length} 张${none.length ? '（base 上的买信号首拒因）：' : ''}`);
  for (const a of none) { const ss = exp.base.sigs.filter((s) => lower(s.token_address) === a).sort((x, y) => String(x.created_at).localeCompare(String(y.created_at))); console.log(`    ${String(meta.sym[a]).padEnd(12).slice(0, 12)} ${a.slice(0, 10)}…${a.slice(-4)} ${meta.w[a]} 腿龄 ${String(meta.legSec[a])}s 起点 ${String(meta.svf[a])}%｜base 买信号 ${ss.length} 行${ss[0] ? `：${ss[0].er || (ss[0].executed ? '已执行' : '-')}｜类型 ${ss[0].pt || '-'}｜腿 ${ss[0].leg || '-'}` : ''}`); }
  const odd = baseOnly.filter((a) => !(byReason.rise_leg_too_short || []).includes(a) && !(byReason.rise_leg_start_high || []).includes(a));
  console.log(`\n  ⚠非两臂拒因导致的「不再买」${odd.length} 张${odd.length ? '——需逐票归因' : ''}`);
  dbManager.destroy && dbManager.destroy();
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
