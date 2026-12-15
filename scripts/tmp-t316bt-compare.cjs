#!/usr/bin/env node
/**
 * T316 同策略回测 vs 实盘逐票对拍 + 亏损归因（只读；182 跑）
 * 用法：node scripts/tmp-t316bt-compare.cjs <liveExpId> <btExpId>
 */
'use strict';
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));

const LIVE = process.argv[2] || '312fab43-7f27-4ed4-b316-30b031fad1db';
const BT = process.argv[3] || '149b200e-3001-4dfc-8d8b-408a933059eb';
const r6 = (x) => Number(x.toFixed(6));
const r1 = (x) => Number(x.toFixed(1));

async function tradesOf(sb, exp) {
  const { data } = await sb.from('trades').select('token_symbol,token_address,trade_direction,trade_status,input_amount,output_amount,unit_price,created_at,executed_at,metadata')
    .eq('experiment_id', exp).eq('trade_status', 'success').limit(2000);
  const by = new Map();
  const t = (x) => new Date(x.executed_at || x.created_at).getTime();
  for (const x of (data || []).slice().sort((a, b) => t(a) - t(b))) {
    const k = x.token_address.toLowerCase();
    let e = by.get(k);
    if (!e) { e = { sym: x.token_symbol, addr: k, buyBnb: 0, sellBnb: 0, buys: 0, sells: 0, firstBuy: null, lastSell: null, pt: null, qty: 0, buyPrices: [], sellLegs: [] }; by.set(k, e); }
    const md = x.metadata || {};
    if (x.trade_direction === 'buy') { e.buyBnb += Number(x.input_amount); e.buys++; e.qty += Number(x.output_amount); e.firstBuy = e.firstBuy || t(x); e.pt = e.pt || md.pointType || null; e.buyPrices.push(Number(x.unit_price)); }
    else { e.sellBnb += Number(x.output_amount); e.sells++; e.qty -= Number(x.input_amount); e.lastSell = t(x); e.sellLegs.push(md.pointType ? `(pt=${md.pointType})` : `${(md.sellDebounce && md.sellDebounce.mode) || ''}`); }
  }
  for (const e of by.values()) {
    e.open = Math.abs(e.qty) > 1e-6; e.gross = e.sellBnb - e.buyBnb; e.retPct = e.buyBnb > 0 ? (e.gross / e.buyBnb) * 100 : 0;
    e.holdSec = e.firstBuy && e.lastSell ? Math.round((e.lastSell - e.firstBuy) / 1000) : null;
  }
  return by;
}

async function signalsOf(sb, exp) {
  const { data } = await sb.from('strategy_signals').select('token_address,token_symbol,signal_type,action,executed,metadata,created_at')
    .eq('experiment_id', exp).order('id', { ascending: true }).limit(5000);
  return data || [];
}

(async () => {
  const sb = await dbManager.getClient();
  const live = await tradesOf(sb, LIVE);
  const bt = await tradesOf(sb, BT);
  const liveSig = await signalsOf(sb, LIVE);
  const btSig = await signalsOf(sb, BT);

  const summarize = (m, label) => {
    let closed = 0, open = 0, wins = 0, buy = 0, sell = 0; const byType = {};
    for (const e of m.values()) {
      if (e.open) { open++; continue; }
      closed++; buy += e.buyBnb; sell += e.sellBnb; if (e.gross > 0) wins++;
      const k = e.pt || '?'; byType[k] = byType[k] || { n: 0, w: 0, gross: 0 }; byType[k].n++; if (e.gross > 0) byType[k].w++; byType[k].gross += e.gross;
    }
    console.log(`\n[${label}] 平仓票=${closed} 未平仓=${open} 盈=${wins} 亏=${closed - wins} | Σ买=${buy.toFixed(6)} Σ卖=${sell.toFixed(6)} 净额=${(sell - buy).toFixed(6)} BNB 收益率=${buy ? ((sell - buy) / buy * 100).toFixed(2) : 0}%`);
    console.log(`[${label}] 按类型:`, Object.entries(byType).map(([k, v]) => `${k}: ${v.n}票 ${v.w}盈 净${v.gross >= 0 ? '+' : ''}${v.gross.toFixed(6)}`).join(' | '));
    return { closed, wins, buy, sell };
  };
  const L = summarize(live, '实盘');
  const B = summarize(bt, '回测');

  // ── 逐票对拍 ──
  const both = [], onlyLive = [], onlyBt = [];
  for (const [a, e] of live) (bt.has(a) ? both : onlyLive).push([a, e, bt.get(a)]);
  for (const [a, e] of bt) if (!live.has(a)) onlyBt.push([a, null, e]);
  const fmt = (e) => e ? `${e.sym} ${e.pt === 'market_maker_regular_pit' ? '做市' : e.pt} ${e.gross >= 0 ? '+' : ''}${e.gross.toFixed(6)}(${r1(e.retPct)}%,${e.holdSec}s${e.buys > 1 ? ',买' + e.buys + '次' : ''})` : '—';
  console.log(`\n=== 逐票对拍：两边都买 ${both.length} 票 | 仅实盘 ${onlyLive.length} 票 | 仅回测 ${onlyBt.length} 票 ===`);
  for (const [a, l, b] of both) {
    const tDiff = l.firstBuy && b.firstBuy ? Math.round((l.firstBuy - b.firstBuy) / 1000) : null;
    console.log(`  both  ${l.sym.padEnd(10)} 实盘 ${l.gross >= 0 ? '+' : ''}${l.gross.toFixed(6)}(${r1(l.retPct)}%) | 回测 ${b.gross >= 0 ? '+' : ''}${b.gross.toFixed(6)}(${r1(b.retPct)}%) | 买入时刻差 ${tDiff}s | 类型 ${l.pt === b.pt ? '同' : l.pt + '≠' + b.pt}`);
  }
  for (const [a, l] of onlyLive) console.log(`  onlyLive  ${fmt(l)}`);
  for (const [a, , b] of onlyBt) console.log(`  onlyBt     ${fmt(b)}`);

  // 仅实盘买的票：回测在那张票上的信号怎么了
  if (onlyLive.length) {
    console.log('\n=== 仅实盘买的票：回测信号去向 ===');
    for (const [a, l] of onlyLive) {
      const ss = btSig.filter((s) => s.token_address.toLowerCase() === a && s.action === 'buy');
      const agg = {};
      for (const s of ss) { const md = s.metadata || {}; const k = md.execution_reason || md.execution_status || (s.executed ? 'executed' : '?'); agg[k] = (agg[k] || 0) + 1; }
      const ls = liveSig.filter((s) => s.token_address.toLowerCase() === a && s.action === 'buy');
      console.log(`  ${l.sym}: 回测买信号 ${ss.length} 条 ${JSON.stringify(agg)} | 实盘买信号 ${ls.length} 条`);
    }
  }

  // ── 亏损归因（两边合并看回测口径，样本更干净；同时列实盘）──
  console.log('\n=== 亏损归因：卖在被拦时浮盈→最终离场（实盘口径）===');
  const aggRet = [...live.values()].filter((e) => !e.open);
  const neg = aggRet.filter((e) => e.gross <= 0);
  const retBuckets = { '<=-40%': 0, '-40~-20%': 0, '-20~0%': 0, '0~20%': 0, '>20%': 0 };
  for (const e of aggRet) { const p = e.retPct; retBuckets[p <= -40 ? '<=-40%' : p <= -20 ? '-40~-20%' : p < 0 ? '-20~0%' : p <= 20 ? '0~20%' : '>20%']++; }
  console.log('回合收益率分布:', JSON.stringify(retBuckets), '| 平均持有秒:', Math.round(aggRet.reduce((a, e) => a + (e.holdSec || 0), 0) / aggRet.length));
  const sum = (arr, f) => r6(arr.reduce((a, e) => a + f(e), 0));
  console.log(`亏损票合计 ${neg.length} 票 Σ${sum(neg, (e) => e.gross)} | 盈利票 Σ${sum(aggRet.filter((e) => e.gross > 0), (e) => e.gross)} | 盈亏比(均盈/均亏)=${(Math.abs(sum(aggRet.filter((e) => e.gross > 0), (e) => e.gross)) / Math.max(1, aggRet.filter((e) => e.gross > 0).length)).toFixed(6)} / ${(Math.abs(sum(neg, (e) => e.gross)) / neg.length).toFixed(6)}`);
  process.exit(0);
})().catch((e) => { console.error('FATAL', e && e.stack || e); process.exit(1); });
