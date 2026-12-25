#!/usr/bin/env node
/**
 * T265 票级时间线（一次性 tmp 脚本；182 跑）：同一张票在多个臂里的卖出时间线 + tick 级价格路径。
 *   node scripts/tmp-t265-token-timeline.cjs <token地址> <实验id>[:臂名] [<实验id>[:臂名] …]
 * 输出：每臂 买入时刻/价 → 逐笔卖出（虚拟时刻 / 腿 / 浮盈 / 峰值浮盈 / 腿龄 / 腿内跌幅 / 成交价 / 所得）；tick 级：持仓期峰值、卖出后 1/5/30 分钟最高价。
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const ID_LABEL = { stallCloseAlmost: '断流90s', stallCloseBase: '断流55s', stallStop: '断流止损', mmShapeBreak: '做市破位', trendLostSell: '下跌趋势确认', downtrendStopA: '下跌止损A', downtrendStopB: '下跌止损B',
  hardStopLoss: '硬止损', graduationTakeProfit1: '毕业①', graduationTakeProfit2: '毕业②', spikeUpTrim: '尖刺上涨', profitTakeProfit100: '收益100%止盈', force_sell: '收尾强平', graduationSell: '毕业全清' };
const IDX77 = { 4: '硬止损', 5: '毕业①', 6: 'pump失衡', 7: '收益100%止盈', 8: '毕业②', 9: '-25全清', 10: '-25减1卡', 11: '-35全清', 12: '市值拱形', 13: '高点停滞', 14: '-15锁盈', 15: '时间止损', 16: 'famous进场撤离', 17: '高浮盈保护', 18: 'trimA', 19: 'trimB' };
const [tokArg, ...arms] = process.argv.slice(2);
const f = (x, n = 4) => (Number.isFinite(x) ? x.toFixed(n) : '-');
const pt = (x, n = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) + '%' : '-');
const hm = (s) => new Date(s).toISOString().slice(5, 19).replace('T', ' ');

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  let TOK = String(tokArg || '').toLowerCase();
  if (TOK && TOK.length < 42) { // 前缀 → 全地址
    const r0 = await db.from('strategy_signals').select('token_address').like('token_address', TOK + '%').limit(1);
    if (r0.data && r0.data[0]) TOK = String(r0.data[0].token_address).toLowerCase();
  }
  const ticks = [];
  let cur = null;
  for (;;) {
    let q = db.from('wss_price_ticks').select('id,price_bnb,block_time,price_outlier,trade_type').eq('token_address', TOK).order('id', { ascending: true }).limit(1000);
    if (cur) q = q.gt('id', cur);
    const r = await q;
    if (r.error) throw new Error(r.error.message);
    const rows = r.data || [];
    ticks.push(...rows.filter((x) => x.price_outlier !== true && Number(x.price_bnb) > 0).map((x) => ({ t: new Date(x.block_time).getTime(), p: Number(x.price_bnb) })));
    if (rows.length < 1000) break;
    cur = rows[rows.length - 1].id;
  }
  ticks.sort((a, b) => a.t - b.t);
  const priceAt = (t) => { let lo = 0; let hi = ticks.length - 1; let ans = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (ticks[m].t <= t) { ans = ticks[m].p; lo = m + 1; } else hi = m - 1; } return ans; };
  const maxBetween = (t0, t1) => { let best = null; let bt = null; for (const k of ticks) { if (k.t < t0) continue; if (k.t > t1) break; if (best === null || k.p > best) { best = k.p; bt = k.t; } } return { p: best, t: bt }; };
  const symbol = { v: null };
  console.log(`══ 票 ${TOK}｜tick ${ticks.length} 笔｜首 ${ticks.length ? hm(ticks[0].t) : '-'} 末 ${ticks.length ? hm(ticks[ticks.length - 1].t) : '-'}｜全史最高 ${ticks.length ? ticks.reduce((a, k) => (k.p > a.p ? k : a)).p.toExponential(3) : '-'}`);
  for (const a of arms) {
    const [expId, name] = a.split(':');
    const e = await db.from('experiments').select('experiment_name, config').eq('id', expId).limit(1);
    const cfg = (e.data && e.data[0] && e.data[0].config) || {};
    const p = await db.from('strategy_library').select('name, version, definition').eq('id', cfg.strategyId).limit(1);
    const row = p.data && p.data[0];
    const legName = (id) => { if (!id) return '(无)'; const m = /^sell_(\d+)_(\d+)$/.exec(id); if (!row || !m) return ID_LABEL[id] || id; const i = Number(m[1]); const l = (row.definition.sellLegs || [])[i]; return (l && (ID_LABEL[l.id] || IDX77[i])) || id; };
    const tr = await db.from('trades').select('trade_direction, input_amount, output_amount, unit_price, created_at, signal_id, token_symbol, success').eq('experiment_id', expId).eq('token_address', TOK).eq('success', true);
    if (tr.error) throw new Error(tr.error.message);
    const rows = (tr.data || []).filter((t) => t.success === true).sort((x, y) => x.created_at.localeCompare(y.created_at));
    if (symbol.v === null && rows[0]) symbol.v = rows[0].token_symbol;
    console.log(`\n── ${name || expId.slice(0, 8)}（${expId.slice(0, 8)}｜${row ? row.name + ' v' + row.version : '?'}｜${(e.data && e.data[0] && e.data[0].experiment_name) || ''}）`);
    if (!rows.filter((t) => t.trade_direction === 'buy').length) { console.log('   （未买入）'); continue; }
    const sigIds = rows.filter((t) => t.trade_direction === 'sell' && t.signal_id).map((t) => t.signal_id);
    const sig = new Map();
    for (let i = 0; i < sigIds.length; i += 50) {
      const s = await db.from('strategy_signals').select('id, metadata').in('id', sigIds.slice(i, i + 50));
      for (const x of s.data || []) sig.set(x.id, x.metadata || {});
    }
    let buyBnb = 0; let sellBnb = 0; let entry = null; let t0 = null; let t1 = null;
    for (const t of rows) {
      if (t.trade_direction === 'buy') { buyBnb += Number(t.input_amount); entry = entry || Number(t.unit_price); t0 = t0 || new Date(t.created_at).getTime(); console.log(`   买入 ${hm(t.created_at)} ${f(Number(t.input_amount), 3)} B @ ${Number(t.unit_price).toExponential(3)}`); continue; }
      const m = sig.get(t.signal_id) || {};
      const tf = m.trendFactors || {};
      const tt = new Date(t.created_at).getTime(); t1 = tt;
      sellBnb += Number(t.output_amount);
      console.log(`   卖出 ${hm(t.created_at)} ${String(legName(m.strategyId)).padEnd(10)} ${f(Number(t.output_amount), 3).padStart(6)} B @ ${Number(t.unit_price).toExponential(3)}｜浮盈 ${pt(Number(m.profitPercent), 0).padStart(7)} 峰 ${pt(Number(tf.peakProfitPct), 0).padStart(7)}｜持有 ${Number.isFinite(Number(m.holdDuration)) ? Math.round(Number(m.holdDuration)) + 's' : '-'}｜腿龄 ${Number.isFinite(Number(tf.fallLegSec)) ? Math.round(Number(tf.fallLegSec)) + 's' : '-'} 腿深 ${pt(Number(tf.fallLegDepthPct), 0)}｜chg5 ${pt(Number(tf.chg5Pct), 0)} curVs ${pt(Number(tf.currentVsLaunchPct), 0)}${m.sellDebounce && m.sellDebounce.mode === 'window' ? `｜等待 ${Math.round(Number(m.sellDebounce.waitMs) / 100) / 10}s 证据 ${m.sellDebounce.ticks}${m.sellDebounce.forced ? ' 强制' : ''}` : ''}`);
    }
    console.log(`   合计：投入 ${f(buyBnb, 3)} 收回 ${f(sellBnb, 3)} 盈亏 ${sellBnb >= buyBnb ? '+' : ''}${f(sellBnb - buyBnb, 3)}（${pt(entry ? ((sellBnb - buyBnb) / buyBnb) * 100 : NaN, 1)}）`);
    if (entry && t0 && ticks.length) {
      const hold = t1 || t0;
      const pk = maxBetween(t0, hold);
      const after = (sec) => { const k = maxBetween(hold, hold + sec * 1000); return k.p ? `${pt((k.p / entry - 1) * 100, 0)}@+${Math.round((k.t - hold) / 1000)}s` : '—'; };
      const all = maxBetween(t0, ticks[ticks.length - 1].t);
      console.log(`   tick：持仓期峰值 ${pk.p ? pt((pk.p / entry - 1) * 100, 0) + ' @' + hm(pk.t).slice(6) : '-'}｜清仓后 5min 内最高 ${after(300)}｜30min 内最高 ${after(1800)}｜其后全程最高 ${all.p ? pt((all.p / entry - 1) * 100, 0) + ' @' + hm(all.t).slice(6) : '-'}`);
    }
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
