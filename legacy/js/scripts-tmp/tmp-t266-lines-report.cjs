#!/usr/bin/env node
/**
 * T266 续·T264 线校准重跑报告（182 跑；只读）：同批基线 vs 多个 TPA 臂（各臂一条门线）
 *   0) 各臂配置对拍：解析到的主包版本 / tpaGate（门线）/ 回测窗口——版本不同显式告警
 *   1) 总览：成交笔数 / 票 / 赢·亏·平 / 胜率 / 净额 / ROI（票级 FIFO：Σ卖出 BNB − Σ买入 BNB；ROI = 净额 ÷ Σ买入）
 *   2) 每个 TPA 臂的门段：买信号 / tpaGate.status 分布 / assessed / hit / 放行 / 分数分位
 *   3) 每个 TPA 臂 × 基线逐票对拍：
 *      a. TPA 臂成交票：基线也成交（其中盈亏逐位相同）/ 仅 TPA 臂成交
 *      b. 基线成交而 TPA 臂未成交：亏/赢（基线盈亏），按该票在本臂全部买信号的 TPA 结论归因
 *         （TPA 全拦 / TPA 放行过但没买成 / 没到 TPA）
 *      c. 同一批票的口径对照：TPA 臂放行集按「基线盈亏」计 vs 按「本臂盈亏」计
 * 用法：node scripts/tmp-t266-lines-report.cjs <基线 expId> <TPA 臂 expId> [<TPA 臂 expId> …]
 */
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const [BASE, ...TPAS] = process.argv.slice(2);
if (!BASE || !TPAS.length) { console.error('用法: tmp-t266-lines-report.cjs <基线 expId> <TPA 臂 expId> […]'); process.exit(1); }
const SIG = (v) => (v >= 0 ? '+' : '') + v.toFixed(4);
const pct = (a, b) => (b > 0 ? (a / b * 100).toFixed(1) + '%' : '-');
const LOWER = (a) => (a || '').toLowerCase();
const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

async function page(db, table, expId, cols) {
  const out = []; let last = ZERO_UUID;
  for (;;) {   // 成交 / 信号 >1000 行：主键 keyset 分页（PostgREST max-rows 静默截断）
    const { data, error } = await db.from(table).select(cols).eq('experiment_id', expId).gt('id', last).order('id', { ascending: true }).limit(1000);
    if (error) throw new Error(`${table} ${expId.slice(0, 8)}: ${error.message}`);
    if (!data || !data.length) break;
    out.push(...data);
    if (data.length < 1000) break;
    last = data[data.length - 1].id;
  }
  return out;
}
function tokenPnl(trades) {
  const m = new Map();
  for (const t of trades) {
    const tok = LOWER(t.token_address);
    let e = m.get(tok);
    if (!e) { e = { tok, sym: t.token_symbol, buy: 0, sell: 0, n: 0 }; m.set(tok, e); }
    if (t.input_currency === 'BNB') e.buy += Number(t.input_amount) || 0;
    if (t.output_currency === 'BNB') e.sell += Number(t.output_amount) || 0;
    e.n++;
  }
  for (const e of m.values()) e.pnl = e.sell - e.buy;
  return m;
}
function summarize(map) {
  const arr = [...map.values()];
  const win = arr.filter((e) => e.pnl > 1e-9), lose = arr.filter((e) => e.pnl < -1e-9);
  const buy = arr.reduce((s, e) => s + e.buy, 0), pnl = arr.reduce((s, e) => s + e.pnl, 0);
  return { n: arr.length, win: win.length, lose: lose.length, zero: arr.length - win.length - lose.length, buy, pnl, roi: buy > 0 ? pnl / buy * 100 : 0, roiTxt: buy > 0 ? (pnl >= 0 ? '+' : '') + (pnl / buy * 100).toFixed(2) + '%' : '-',
    winSum: win.reduce((s, e) => s + e.pnl, 0), loseSum: lose.reduce((s, e) => s + e.pnl, 0) };
}
const rowOf = (name, s, cnt) => `   ${name.padEnd(12)} ${String(cnt).padStart(6)}   ${String(s.n).padStart(4)}   ${String(s.win).padStart(3)}/${String(s.lose).padStart(3)}/${String(s.zero).padStart(2)}   ${pct(s.win, s.win + s.lose).padStart(6)}   ${SIG(s.pnl).padStart(9)}    ${s.roiTxt}`;
const ls = (arr) => { let s = 0; for (const e of arr) s += e.pnl; return s; };
const q = (arr, p) => { const a = arr.filter((v) => v != null && Number.isFinite(v)).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(2) : '-'; };

(async () => {
  const db = dbManager.getClient();
  // ── 0) 配置对拍 ──
  const arms = [{ id: BASE, name: '基线' }, ...TPAS.map((id) => ({ id, name: 'TPA' }))];
  const packs = new Set();
  for (const a of arms) {
    const { data: e, error } = await db.from('experiments').select('id,experiment_name,status,config').eq('id', a.id).single();
    if (error || !e) throw new Error('实验查询失败 ' + a.id.slice(0, 8) + ': ' + (error && error.message));
    const c = typeof e.config === 'string' ? JSON.parse(e.config) : (e.config || {});
    const sr = c.strategyResolved || {};
    const g = c.tpaGate || null;
    a.exp = e.experiment_name; a.status = e.status; a.pack = sr.version ?? null; a.packName = sr.name || sr.id || null; a.resolvedAt = sr.resolvedAt || null; a.tpaGate = g; a.bt = c.backtest;
    packs.add(`${a.packName}#${a.pack}`);
    a.label = g && g.lines && g.lines.scoreThr != null ? `TPA 线 ${g.lines.scoreThr}` : (g ? 'TPA 缺省线' : 'TPA 不激活');
  }
  console.log('══ 0) 各臂配置 ══');
  for (const a of arms) console.log(`   ${a.id.slice(0, 8)} ${a.exp} [${a.status}] | ${a.label}（tpaGate ${JSON.stringify(a.tpaGate)}）| 包 ${a.packName} v${a.pack}（${a.resolvedAt}）| 回测 ${JSON.stringify(a.bt)}`);
  if (packs.size !== 1) console.log('   ⚠ 各臂解析到的包不同（名称#版本）——除非是冻结包与原包同定义（tmp-t266-pack-verify.cjs 核对过），否则对拍无效');
  // ── 数据装载 ──
  for (const a of arms) {
    const [trades, sigs] = await Promise.all([
      page(db, 'trades', a.id, 'id,token_address,token_symbol,trade_direction,input_currency,output_currency,input_amount,output_amount'),
      page(db, 'strategy_signals', a.id, 'id,token_address,signal_type,executed,created_at,metadata'),
    ]);
    a.trades = trades; a.map = tokenPnl(trades); a.sum = summarize(a.map);
    a.buys = sigs.filter((s) => s.signal_type === 'BUY'); a.sells = sigs.filter((s) => s.signal_type === 'SELL');   // 买信号按 signal_type 认（action 列为小写 buy/sell）
  }
  // ── 1) 总览 ──
  const b = arms[0];
  console.log('\n══ 1) 总览（票级 FIFO）══');
  console.log('   臂            成交笔数   票   赢/亏/平      胜率    净额(BNB)     ROI');
  console.log(rowOf('基线', b.sum, b.trades.length));
  for (const a of arms.slice(1)) {
    console.log(rowOf(a.label, a.sum, a.trades.length));
    const d = a.sum.roi - b.sum.roi;
    console.log(`   ${''.padEnd(12)} 对基线：ROI ${d >= 0 ? '+' : ''}${d.toFixed(2)}pt / 净额 ${SIG(a.sum.pnl - b.sum.pnl)} B / 票 ${a.sum.n - b.sum.n >= 0 ? '+' : ''}${a.sum.n - b.sum.n}`);
  }
  // ── 2) 门段 ──
  console.log('\n══ 2) TPA 各臂门段（买信号）══');
  for (const a of arms.slice(1)) {
    const st = {}; let assessed = 0, hit = 0, pass = 0, passExec = 0, passNotExec = 0, hitExec = 0;
    const scores = []; const codes = {};
    for (const s of a.buys) {
      const g = s.metadata && s.metadata.tpaGate;
      if (!g) continue;
      st[g.status] = (st[g.status] || 0) + 1;
      if (g.status !== 'assessed') continue;
      assessed++;
      scores.push(g.score);
      if (g.hit) { hit++; codes[g.code || '?'] = (codes[g.code || '?'] || 0) + 1; if (s.executed) hitExec++; }
      else { pass++; if (s.executed) passExec++; else passNotExec++; }
    }
    console.log(`   ${a.label}：买信号 ${a.buys.length} / 成交买 ${a.buys.filter((s) => s.executed).length} | tpaGate.status ${JSON.stringify(st)} | assessed ${assessed} / hit ${hit}（${JSON.stringify(codes)}）/ 放行 ${pass}（其中执行 ${passExec}、被后门拒或耗尽 ${passNotExec}）| 拦但执行 ${hitExec}`);
    console.log(`   ${''.padEnd(12)} assessed 分数分位 p10/p25/p50/p75/p90: ${[0.1, 0.25, 0.5, 0.75, 0.9].map((p) => q(scores, p)).join(' / ')}`);
  }
  // ── 3) 逐票对拍 ──
  console.log('\n══ 3) TPA 各臂 × 基线 逐票对拍 ══');
  for (const a of arms.slice(1)) {
    // 每票全部买信号的 TPA 结论汇总（只看首个信号会把「后被 TPA 拦」的票算成 not_reached）
    const verdict = new Map();
    for (const s of a.buys) {
      const tok = LOWER(s.token_address);
      let v = verdict.get(tok);
      if (!v) { v = { n: 0, assessed: 0, hit: 0, pass: 0 }; verdict.set(tok, v); }
      const g = s.metadata && s.metadata.tpaGate;
      v.n++;
      if (g && g.status === 'assessed') { v.assessed++; if (g.hit) v.hit++; else v.pass++; }
    }
    // 未成交票的归因：TPA 全拦（有评估、有拦、无放行）/ TPA 放行过但没买成（被后门拒或耗尽）/ 没到 TPA（前门 FP 全拦）
    const firstVerdict = (tok) => {
      const v = verdict.get(tok);
      if (!v || !v.assessed) return 'not_reached';
      if (v.pass > 0) return 'tpa_passed_not_bought';
      return 'tpa_blocked_only';
    };
    const aToks = [...a.map.values()], bToks = [...b.map.values()];
    const inB = aToks.filter((e) => b.map.has(e.tok)), onlyA = aToks.filter((e) => !b.map.has(e.tok));
    const same = inB.filter((e) => Math.abs(b.map.get(e.tok).pnl - e.pnl) < 1e-9);
    console.log(`\n【${a.label}】`);
    console.log(`   a. TPA 臂成交 ${aToks.length} 票：基线也成交 ${inB.length}（盈亏逐位相同 ${same.length}）/ 仅 TPA 臂成交 ${onlyA.length}`);
    console.log(`      TPA 臂放行集：按本臂盈亏 赢 ${a.sum.win} / 亏 ${a.sum.lose}，净额 ${SIG(a.sum.pnl)}，ROI ${a.sum.roiTxt}
      按基线盈亏 赢 ${inB.filter((e) => b.map.get(e.tok).pnl > 1e-9).length} / 亏 ${inB.filter((e) => b.map.get(e.tok).pnl < -1e-9).length}，净额 ${SIG(ls(inB))}；ROI ${inB.length ? (ls(inB) >= 0 ? '+' : '') + (ls(inB) / inB.reduce((s2, e) => s2 + e.buy, 0) * 100).toFixed(2) + '%' : '-'}`);
    // 分位定位：放行集在基线盈亏分布里的位置（用基线全部成交票的赢/亏比例做参照）
    const bWinRate = b.sum.win / Math.max(1, b.sum.win + b.sum.lose);
    const pWinBase = inB.filter((e) => b.map.get(e.tok).pnl > 1e-9).length / Math.max(1, inB.filter((e) => Math.abs(b.map.get(e.tok).pnl) > 1e-9).length);
    console.log(`      同口径胜率：放行集（按基线盈亏）${(pWinBase * 100).toFixed(1)}% vs 基线全集 ${(bWinRate * 100).toFixed(1)}%`);
    // b. 基线成交而 TPA 臂未成交
    const notA = bToks.filter((e) => !a.map.has(e.tok));
    const byV = {};
    for (const e of notA) {
      const v = firstVerdict(e.tok);
      byV[v] = byV[v] || { n: 0, lose: 0, win: 0, sum: 0 };
      byV[v].n++; if (e.pnl < -1e-9) byV[v].lose++; else if (e.pnl > 1e-9) byV[v].win++; byV[v].sum += e.pnl;
    }
    const lost = notA.filter((e) => e.pnl < -1e-9), won = notA.filter((e) => e.pnl > 1e-9);
    console.log(`   b. 基线成交而本臂未成交 ${notA.length} 票：亏 ${lost.length}（Σ${ls(lost).toFixed(4)}）/ 赢 ${won.length}（Σ+${ls(won).toFixed(4)}）| 归因（该票在本臂全部买信号的 TPA 结论）: ${Object.entries(byV).map(([k, v]) => `${k} ${v.n} 票（亏 ${v.lose} / 赢 ${v.win}，亏损率 ${pct(v.lose, v.lose + v.win)}，基线净额 ${SIG(v.sum)}）`).join('；')}`);
    console.log(`      基线成交票中本臂也成交（放行）的比例：${pct(inB.length, b.sum.n)}`);
  }
  console.log(`\n   基线全部成交票：${b.sum.n} 票，赢 ${b.sum.win} / 亏 ${b.sum.lose}（亏损率 ${pct(b.sum.lose, b.sum.win + b.sum.lose)}），净额 ${SIG(b.sum.pnl)} B，赢的合计 +${b.sum.winSum.toFixed(4)} / 亏的合计 ${b.sum.loseSum.toFixed(4)} → 平均赢 ${(b.sum.winSum / Math.max(1, b.sum.win)).toFixed(4)} / 平均亏 ${(Math.abs(b.sum.loseSum) / Math.max(1, b.sum.lose)).toFixed(4)} B → 盈亏平衡亏损率 ${(b.sum.winSum / Math.max(1, b.sum.win) / (b.sum.winSum / Math.max(1, b.sum.win) + Math.abs(b.sum.loseSum) / Math.max(1, b.sum.lose)) * 100).toFixed(1)}%`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
