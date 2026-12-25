#!/usr/bin/env node
/**
 * T266 引擎 A/B 报告（182 跑；只读）：同批基线 vs TPA 臂（集合窗 / w1003 两族通用）
 *   0) 两臂配置对拍：解析到的主包版本 / 点位类型激活表 / 回测窗口 / tpaGate——版本不同则对拍无效（显式告警）
 *   1) 两臂总览：成交票 / 胜率 / 净额 / ROI（票级 FIFO：Σ卖出 BNB − Σ买入 BNB；ROI = 净额 ÷ Σ买入）
 *   2) TPA 臂门段分布（strategy_signals.metadata.tpaGate）：assessed / hit / 各 code / 放行
 *   3) 放行集明细：TPA 臂成交票 × 同票在基线臂的盈亏（同批同策略 → 同票买卖点应一致）
 *   4) 拦截集对拍：基线成交票里 TPA 臂未成交的票——按 TPA 首个信号的门结论归类（亏/赢）
 * 用法：node scripts/tmp-t266-ab-report.cjs <baseExpId> <tpaExpId>
 */
'use strict';
require('dotenv').config({ path: require('path').join(__dirname, '../config/.env') });
const { dbManager } = require('../src/services/dbManager');
const [BASE, TPA] = process.argv.slice(2);
if (!BASE || !TPA) { console.error('用法: tmp-t266-ab-report.cjs <baseExpId> <tpaExpId>'); process.exit(1); }
const SIG = (v) => (v >= 0 ? '+' : '');
const pct = (a, b) => (b > 0 ? (a / b * 100).toFixed(2) + '%' : '-');

async function loadTrades(db, expId) {
  const out = [];
  let last = '00000000-0000-0000-0000-000000000000';
  for (;;) {   // 成交 >1000 笔：主键 keyset 分页（PostgREST max-rows 静默截断）
    const { data, error } = await db.from('trades')
      .select('id,token_address,token_symbol,trade_direction,input_currency,output_currency,input_amount,output_amount,created_at')
      .eq('experiment_id', expId).gt('id', last).order('id', { ascending: true }).limit(1000);
    if (error) throw new Error('trades: ' + error.message);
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
    const tok = (t.token_address || '').toLowerCase();
    let e = m.get(tok);
    if (!e) { e = { tok, sym: t.token_symbol, buy: 0, sell: 0, n: 0 }; m.set(tok, e); }
    if (t.input_currency === 'BNB') e.buy += Number(t.input_amount) || 0;
    if (t.output_currency === 'BNB') e.sell += Number(t.output_amount) || 0;
    e.n++;
  }
  for (const e of m.values()) e.pnl = e.sell - e.buy;
  return m;
}
const summarize = (map) => {
  const arr = [...map.values()];
  const win = arr.filter((e) => e.pnl > 1e-9), lose = arr.filter((e) => e.pnl < -1e-9);
  const buy = arr.reduce((s, e) => s + e.buy, 0), pnl = arr.reduce((s, e) => s + e.pnl, 0);
  return { n: arr.length, win: win.length, lose: lose.length, zero: arr.length - win.length - lose.length, buy, pnl, roi: buy > 0 ? pnl / buy * 100 : 0,
    winSum: win.reduce((s, e) => s + e.pnl, 0), loseSum: lose.reduce((s, e) => s + e.pnl, 0) };
};

(async () => {
  const db = dbManager.getClient();
  // 0) 两臂配置对拍
  const cfgOf = new Map();
  for (const id of [BASE, TPA]) {
    const { data: e, error } = await db.from('experiments').select('id,experiment_name,status,config').eq('id', id).single();
    if (error || !e) throw new Error('实验查询失败 ' + id.slice(0, 8) + ': ' + (error && error.message));
    cfgOf.set(id, typeof e.config === 'string' ? JSON.parse(e.config) : (e.config || {}));
    cfgOf.get(id).__name = e.experiment_name; cfgOf.get(id).__status = e.status;
  }
  const srOf = (id) => (cfgOf.get(id).strategyResolved || {});
  console.log('══ 0) 两臂配置对拍 ══');
  for (const [name, id] of [['基线', BASE], ['TPA 臂', TPA]]) {
    const c = cfgOf.get(id), sr = srOf(id), pt = sr.pointTypes || {};
    console.log(`   ${name.padEnd(6)} ${id.slice(0, 8)} ${c.__name} [${c.__status}] | 主包 v${sr.version ?? '?'}（${sr.resolvedAt || '?'}）| 回测 ${JSON.stringify(c.backtest)} | tpaGate ${JSON.stringify(c.tpaGate || null)}`);
    console.log(`          点位类型 激活 ${JSON.stringify(pt.active)} 未激活 ${JSON.stringify(pt.inactive)}（来源 ${pt.source || '?'}）`);
  }
  if (srOf(BASE).version !== srOf(TPA).version) console.log('   ⚠⚠ 两臂解析到的主包版本不同——对拍无效（并行会话在两臂启动之间重新部署了主包）');
  if (JSON.stringify(srOf(BASE).pointTypes) !== JSON.stringify(srOf(TPA).pointTypes)) console.log('   ⚠ 两臂点位类型激活表不同');
  const [bTrades, tTrades] = await Promise.all([loadTrades(db, BASE), loadTrades(db, TPA)]);
  const bMap = tokenPnl(bTrades), tMap = tokenPnl(tTrades);
  const bs = summarize(bMap), ts = summarize(tMap);
  console.log('══ 1) 总览（票级 FIFO）══');
  console.log('   臂        成交笔数  票   赢/亏/平        胜率    净额(BNB)        ROI');
  for (const [name, s, cnt] of [['基线', bs, bTrades.length], ['TPA 臂', ts, tTrades.length]]) {
    console.log(`   ${name.padEnd(8)} ${String(cnt).padStart(6)}   ${String(s.n).padStart(3)}  ${s.win}/${s.lose}/${s.zero}   ${pct(s.win, s.win + s.lose).padStart(7)}   ${SIG(s.pnl)}${s.pnl.toFixed(4).padStart(9)}     ${SIG(s.roi)}${s.roi.toFixed(2)}%`);
  }
  // 2) TPA 门段分布
  const sigs = [];
  let last = '00000000-0000-0000-0000-000000000000';
  for (;;) {
    const { data, error } = await db.from('strategy_signals').select('id,token_address,action,signal_type,executed,created_at,metadata')
      .eq('experiment_id', TPA).gt('id', last).order('id', { ascending: true }).limit(1000);
    if (error) throw new Error('signals: ' + error.message);
    if (!data || !data.length) break;
    sigs.push(...data);
    if (data.length < 1000) break;
    last = data[data.length - 1].id;
  }
  const buys = sigs.filter((s) => s.signal_type === 'BUY');   // 买信号按 signal_type 认（action 列为小写 buy/sell）
  const gateOf = (s) => (s.metadata && s.metadata.tpaGate) || null;
  const st = {}; const codes = {}; let hit = 0, assessed = 0, executedBuy = 0;
  for (const s of buys) {
    const g = gateOf(s);
    if (s.executed) executedBuy++;
    if (!g) continue;
    st[g.status] = (st[g.status] || 0) + 1;
    if (g.status === 'assessed') { assessed++; if (g.hit) { hit++; codes[g.code || '?'] = (codes[g.code || '?'] || 0) + 1; } }
  }
  const gl = {}; for (const s of buys) { const g = s.metadata && s.metadata.gateLayer; const k = g ? (g.status || JSON.stringify(g).slice(0, 20)) : 'none'; gl[k] = (gl[k] || 0) + 1; }
  console.log('\n══ 2) TPA 臂门段（买信号）══');
  console.log(`   买信号 ${buys.length} / 已执行买 ${executedBuy} | tpaGate.status 分布 ${JSON.stringify(st)} | assessed ${assessed} / hit ${hit}（code ${JSON.stringify(codes)}）/ 放行 ${assessed - hit}`);
  // 放行但未执行：后续门（AF/作弊/BP）拒
  const passNotExec = buys.filter((s) => { const g = gateOf(s); return g && g.status === 'assessed' && !g.hit && !s.executed; });
  const blockedExec = buys.filter((s) => { const g = gateOf(s); return g && g.hit && s.executed; });
  console.log(`   TPA 放行但未执行（后门拒/耗尽）${passNotExec.length} | TPA 拦但已执行 ${blockedExec.length}`);
  // 分数分布（assessed）
  const scores = buys.map(gateOf).filter((g) => g && g.status === 'assessed').map((g) => g.score).filter((v) => v != null).sort((a, b) => a - b);
  const q = (p) => (scores.length ? scores[Math.min(scores.length - 1, Math.floor(scores.length * p))].toFixed(2) : '-');
  console.log(`   放行信号 score 分位（放行且未执行+执行）: p10 ${q(0.1)} / p50 ${q(0.5)} / p90 ${q(0.9)}（n=${scores.length}）`);
  void gl;
  // 3) 放行集明细
  console.log('\n══ 3) TPA 臂成交票 × 同票基线盈亏 ══');
  const rows = [...tMap.values()].sort((a, b) => b.pnl - a.pnl);
  let same = 0, diff = 0, onlyTpa = 0, samePnlB = 0, samePnlT = 0;
  for (const e of rows) {
    const b = bMap.get(e.tok);
    if (!b) { onlyTpa++; continue; }
    if (Math.abs(b.pnl - e.pnl) < 1e-9) { same++; samePnlB += b.pnl; samePnlT += e.pnl; } else { diff++; samePnlT += e.pnl; }
  }
  console.log(`   TPA 臂 ${rows.length} 票：基线也成交 ${rows.length - onlyTpa}（盈亏逐位相同 ${same} / 不同 ${diff}）| 仅 TPA 臂成交 ${onlyTpa}`);
  console.log(`   这些票在 TPA 臂合计 ${SIG(samePnlT)}${samePnlT.toFixed(4)}；其中与基线盈亏相同的 ${same} 票在基线合计 ${SIG(samePnlB)}${samePnlB.toFixed(4)}`);
  for (const e of rows.slice(0, 12)) {
    const b = bMap.get(e.tok);
    const s = buys.find((x) => (x.token_address || '').toLowerCase() === e.tok && x.executed) || buys.find((x) => (x.token_address || '').toLowerCase() === e.tok);
    const g = s ? gateOf(s) : null;
    console.log(`   ${e.tok.slice(0, 10)} ${(e.sym || '').slice(0, 10).padEnd(10)} TPA臂 ${SIG(e.pnl)}${e.pnl.toFixed(4).padStart(8)} | 基线 ${b ? SIG(b.pnl) + b.pnl.toFixed(4) : ' 未成交'} | 首信号 ${s ? s.created_at.slice(11, 19) : '-'} score ${g && g.score != null ? g.score.toFixed(2) : '-'} nw=${g && g.newWalletPct != null ? g.newWalletPct : '-'}% ret=${g && g.retailPct != null ? g.retailPct : '-'}% holders=${g ? g.holdersAnalyzed : '-'}`);
  }
  if (rows.length > 12) console.log(`   … 共 ${rows.length} 票（其余 ${rows.length - 12} 票省略）`);
  // 4) 拦截集对拍
  console.log('\n══ 4) 基线成交票里 TPA 臂未成交的票（=被 TPA 门或后续差异挡掉）══');
  const blocked = [...bMap.values()].filter((e) => !tMap.has(e.tok));
  const bl = blocked.filter((e) => e.pnl < -1e-9), bw = blocked.filter((e) => e.pnl > 1e-9);
  console.log(`   ${blocked.length} 票：亏 ${bl.length}（Σ${bl.reduce((s, e) => s + e.pnl, 0).toFixed(4)}）/ 赢 ${bw.length}（Σ+${bw.reduce((s, e) => s + e.pnl, 0).toFixed(4)}）`);
  const firstTok = new Map();
  for (const s of buys) { const tok = (s.token_address || '').toLowerCase(); if (!firstTok.has(tok)) firstTok.set(tok, s); }
  const byCode = {};
  for (const e of blocked) { const s = firstTok.get(e.tok); const g = s ? gateOf(s) : null; const k = g ? `${g.status}${g.hit ? '/' + g.code : ''}` : '无买信号'; byCode[k] = byCode[k] || { n: 0, pnl: 0 }; byCode[k].n++; byCode[k].pnl += e.pnl; }
  console.log('   按首买信号 TPA 结论: ' + Object.entries(byCode).map(([k, v]) => `${k} ${v.n}票(Σ${SIG(v.pnl)}${v.pnl.toFixed(3)})`).join(' | '));
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
