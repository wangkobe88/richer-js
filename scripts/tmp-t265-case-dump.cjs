#!/usr/bin/env node
/**
 * T265 续·单票复盘（一次性 tmp 脚本；182 跑，只读）：某实验里某张票的 信号 / 成交 / 逐笔 tick 时间线，
 * 用于逐条核对用户反馈（卖出偏晚 / 断流未跌 / 断流误触 / debounce 是否正常 / 卖早了）。
 * 用法：node scripts/tmp-t265-case-dump.cjs <实验id> <token地址> [--before 60] [--after 120] [--all]
 *   --before/--after  tick 窗口=首笔卖出信号前 N 秒 ~ 末笔卖出后 M 秒（缺省 60/120）；--all=从买入前 10s 到末笔卖出后 120s
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const argv = process.argv.slice(2);
const EXP = argv[0];
const TOK = String(argv[1] || '').toLowerCase();
const num = (k, d) => { const i = argv.indexOf(k); return i >= 0 && Number.isFinite(Number(argv[i + 1])) ? Number(argv[i + 1]) : d; };
const BEFORE = num('--before', 60); const AFTER = num('--after', 120); const ALL = argv.includes('--all');
if (!EXP || !TOK) { console.error('用法：node scripts/tmp-t265-case-dump.cjs <实验id> <token地址> [--before 60] [--after 120] [--all]'); process.exit(2); }
const f = (x, n = 4) => (Number.isFinite(x) ? x.toFixed(n) : '—');
const pct = (x, n = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) + '%' : '—');
const GATE_LABEL = { pump_arm_hold: '泵失衡臂', famous_hold: 'famous在场', smart_hold: '聪明钱在场', machine_hold: '机器吸筹', recovery_hold: '低位回涨', strong_downtrend_hold: '强下跌趋势', stall_quiet_hold: '低活跃度断流过滤', activity_hold: '活跃度尚在不小亏离场' };
const SPT_SHORT = { ultra_cap: '超高市值', high_cap: '高市值', mid_cap: '中等市值', low_cap: '低市值', normal: '地板市值' };

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const e = await db.from('experiments').select('experiment_name, config').eq('id', EXP).limit(1);
  const cfg = (e.data && e.data[0] && e.data[0].config) || {};
  const p = await db.from('strategy_library').select('name, version, definition').eq('id', cfg.strategyId).limit(1);
  const row = p.data && p.data[0];
  const legs = (row && row.definition.sellLegs) || [];
  const legOf = (id) => { const m = /^sell_(\d+)_(\d+)$/.exec(id || ''); if (!m) return null; return legs[Number(m[1])] || null; };
  const legName = (id) => { const l = legOf(id); return l ? (l.name || l.id) : (id || '(无)'); };
  // T265 续二：腿带 sellDebounce.byType（按卖出点位类型的确认窗覆盖）时一并列出
  const winText = (p) => `冻结 ${p.debounceMs}ms · ≥${p.minTicks}tick · 上限 ${p.maxWaitMs / 1000}s`;
  const debText = (l) => {
    if (!l) return '(腿不在当前库版)';
    if (l.bypassDebounce) return '立即卖';
    const bt = l.sellDebounce && l.sellDebounce.byType;
    const ovr = bt ? Object.keys(bt).map((k) => `${SPT_SHORT[k] || k}:${bt[k].debounceMs}ms·≥${bt[k].minTicks}tick`).join('；') : '';
    return winText(l.sellDebounce) + (ovr ? `［按类型覆盖：${ovr}］` : '');
  };
  console.log(`══ ${e.data && e.data[0] && e.data[0].experiment_name}（${EXP.slice(0, 8)}）｜包 ${row ? row.name + ' v' + row.version : '?'}｜票 ${TOK}`);

  // 信号 / 成交
  const sigs = []; let cur = null;
  for (;;) {
    let q = db.from('strategy_signals').select('id, action, executed, created_at, metadata').eq('experiment_id', EXP).eq('token_address', TOK).order('id', { ascending: true }).limit(1000);
    if (cur) q = q.gt('id', cur);
    const r = await q; if (r.error) throw new Error(r.error.message);
    sigs.push(...(r.data || [])); if ((r.data || []).length < 1000) break; cur = r.data[r.data.length - 1].id;
  }
  const tr = await db.from('trades').select('id, trade_direction, input_amount, output_amount, unit_price, created_at, success, signal_id').eq('experiment_id', EXP).eq('token_address', TOK);
  const trades = ((tr.data || []).filter((t) => t.success === true)).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const buy = trades.find((t) => t.trade_direction === 'buy');
  if (!buy) { console.log('（本实验未买入该票）'); process.exit(0); }
  const tBuy = new Date(buy.created_at).getTime();
  const rel = (iso) => { const s = (new Date(iso).getTime() - tBuy) / 1000; return (s >= 0 ? '+' : '') + s.toFixed(0) + 's'; };
  console.log(`买入 ${buy.created_at.slice(5, 19)}（T0） ${f(Number(buy.input_amount), 3)} B @ ${Number(buy.unit_price).toExponential(3)}`);
  const sym = {};
  for (const s of sigs) {
    const m = s.metadata || {};
    const id = m.strategyId;
    sym[s.id] = { id, m };
    const isSell = s.action === 'sell';
    const st = m.execution_status || (s.executed === true ? 'executed' : '');
    if (!isSell) {
      console.log(`  [${rel(s.created_at)}] ${s.action.toUpperCase()} 信号 ${id || ''} ${st}｜${m.strategyName || ''}`);
      continue;
    }
    const tf = m.trendFactors || {};
    const d = m.sellDebounce;
    const pt = m.sellPointType && m.sellPointType.type;
    console.log(`  [${rel(s.created_at)}] SELL 信号 ${id}「${legName(id)}」 ${st}${m.execution_reason ? '（' + m.execution_reason + '）' : ''}｜类型 ${pt || '-'} 市值 ${f(Number(tf.marketCap), 2)}`);
    console.log(`      浮盈 ${pct(Number(m.profitPercent), 1)} 峰值 ${pct(Number(tf.peakProfitPct), 1)}｜买点前30s成交 ${f(Number(tf.entryActTotalBnb30s), 3)}B 距买入后峰值 ${pct(Number(tf.drawdownFromHighestSinceLastBuy), 1)}｜腿龄 ${Number.isFinite(Number(tf.fallLegSec)) ? Number(tf.fallLegSec).toFixed(1) + 's' : '—'} 腿深 ${pct(Number(tf.fallLegDepthPct), 1)}｜chg5 ${pct(Number(tf.chg5Pct))} chg30 ${pct(Number(tf.chg30Pct))}｜现价较发行 ${pct(Number(tf.currentVsLaunchPct), 0)}｜idle ${Number.isFinite(Number(tf.idleSecSinceLastSubstantialTick)) ? Number(tf.idleSecSinceLastSubstantialTick).toFixed(0) + 's' : '—'}｜持有 ${m.holdDuration != null ? Math.round(Number(m.holdDuration)) + 's' : '—'}`);
    console.log(`      act10s：买 ${f(Number(tf.actBuyBnb), 3)}B ${tf.actBuyers ?? '—'} 笔 / 卖 ${f(Number(tf.actSellBnb), 3)}B ${tf.actSellers ?? '—'} 笔｜去抖：腿=${debText(legOf(id))} 本信号=${d ? (d.mode === 'window' ? `冻结 ${d.debounceMs}ms${d.type ? '［' + (SPT_SHORT[d.type] || d.type) + '覆盖］' : ''} 实际 ${d.waitMs}ms 证据 ${d.ticks}/${d.minTicks}${d.forced ? ' 强制' : ''}` : '立即卖（旁路）') : '无留痕'}`);
    if (m.stallClose) console.log(`      stallClose：${JSON.stringify(m.stallClose)}`);
    if (m.sellGateLayer && Array.isArray(m.sellGateLayer.rows)) {
      const rows = m.sellGateLayer.rows.map((r) => `${GATE_LABEL[r.id] || r.id}:${r.blocked ? '🚫拦' : (r.hit ? (r.activated ? '命中' : '命中·未激活') : (r.activated ? '通过' : '—'))}`);
      console.log(`      门层（v${m.sellGateLayer.v}）：${rows.join(' ｜ ')}`);
      // T265 续三：第八门行（活跃度尚在不小亏离场）的值列=卖出评估时刻近 30s 成交额 · 活跃度 · 浮盈
      const actRow = m.sellGateLayer.rows.find((r) => r.id === 'activity_hold');
      if (actRow) console.log(`      第八门：${actRow.value} ｜ ${actRow.blocked ? '🚫 拦' : actRow.hit ? (actRow.activated ? '命中' : '命中·未激活') : '不命中'}｜线：${actRow.line}`);
    }
  }
  for (const t of trades) {
    if (t.trade_direction === 'buy') continue;
    const s = t.signal_id ? sym[t.signal_id] : null;
    console.log(`  [${rel(t.created_at)}] 成交卖出 ${f(Number(t.output_amount), 4)} B @ ${Number(t.unit_price).toExponential(3)}｜腿 ${s && s.id ? legName(s.id) : '(无信号)'}`);
  }
  console.log(`  合计盈亏 ${f(trades.reduce((a, t) => a + (t.trade_direction === 'buy' ? -Number(t.input_amount) : Number(t.output_amount)), 0), 4)} B`);

  // ticks
  const ticks = []; cur = null;
  for (;;) {
    let q = db.from('wss_price_ticks').select('id, trade_type, price_bnb, bnb_amount, token_amount, block_time, price_outlier, trader_address, sender_address').eq('token_address', TOK).order('id', { ascending: true }).limit(1000);
    if (cur) q = q.gt('id', cur);
    const r = await q; if (r.error) throw new Error(r.error.message);
    const rows = r.data || []; ticks.push(...rows); if (rows.length < 1000) break; cur = rows[rows.length - 1].id;
  }
  ticks.sort((a, b) => new Date(a.block_time) - new Date(b.block_time) || Number(a.id) - Number(b.id));
  const sellSigs = sigs.filter((s) => s.action === 'sell');
  const firstSell = sellSigs.length ? new Date(sellSigs[0].created_at).getTime() : tBuy;
  const lastExec = trades.filter((t) => t.trade_direction === 'sell').reduce((a, t) => Math.max(a, new Date(t.created_at).getTime()), tBuy);
  const w0 = ALL ? tBuy - 10e3 : firstSell - BEFORE * 1000;
  const w1 = lastExec + AFTER * 1000;
  const inWin = ticks.filter((k) => { const t = new Date(k.block_time).getTime(); return t >= w0 && t <= w1; });
  // 价格基准：成交价量纲对齐（成交 unit_price 与 tick price_bnb 同量纲时用成交价，否则用窗口首 tick）
  const afterBuy = ticks.filter((k) => new Date(k.block_time).getTime() >= tBuy - 2000 && Number(k.price_bnb) > 0);
  const firstT = (afterBuy[0] || inWin.find((k) => Number(k.price_bnb) > 0));
  const ratio = firstT ? Number(buy.unit_price) / Number(firstT.price_bnb) : NaN;
  const sameScale = ratio > 0.5 && ratio < 2;
  const base = sameScale ? Number(buy.unit_price) : (firstT ? Number(firstT.price_bnb) : NaN);
  console.log(`\n  ticks 全史 ${ticks.length} 笔｜窗口 [${ALL ? '买入前 10s' : '首笔卖出信号前 ' + BEFORE + 's'} ~ 末笔卖出后 ${AFTER}s] 内 ${inWin.length} 笔｜价格=相对${sameScale ? '买入成交价' : '买入后首 tick（成交价与 tick 量纲不一致 ' + (ratio ? ratio.toExponential(2) : '—') + '）'}｜尘=单笔 <0.01 B（不计入断流足额水位）`);
  const marks = new Map();
  for (const s of sigs) { const t = new Date(s.created_at).getTime(); marks.set(t, (marks.get(t) || '').concat(s.action === 'sell' ? (s.metadata && s.metadata.execution_status === 'blocked' ? ' ◆拦' : ' ◆卖信号') : ' ◆买信号')); }
  for (const t of trades) { const k = new Date(t.created_at).getTime(); marks.set(k, (marks.get(k) || '') + (t.trade_direction === 'buy' ? ' ▲买入成交' : ' ▼卖出成交')); }
  let prevSub = null; // 上一笔足额 tick 时刻
  let peak = -Infinity;
  for (const k of ticks) { const t = new Date(k.block_time).getTime(); if (t < w0 || t > w1) { if (t < w0 && Number(k.bnb_amount) >= 0.01 && k.price_outlier !== true) prevSub = t; continue; } }
  let last = null;
  for (const k of inWin) {
    const t = new Date(k.block_time).getTime();
    const p = Number(k.price_bnb); const amt = Number(k.bnb_amount);
    const relP = base > 0 && p > 0 ? (p / base - 1) * 100 : NaN;
    if (k.price_outlier !== true && p > 0 && Number.isFinite(relP)) peak = Math.max(peak, relP);
    const mk = marks.get(t) || '';
    // 压缩连续小波动：相邻 tick <1.2s 且价格变化 <0.4% 且无标记 → 合并计数
    if (last && !mk && t - last.t < 1200 && Math.abs(relP - last.relP) < 0.4) { last.n++; last.t = t; last.amt += amt; last.tEnd = t; continue; }
    if (last) printLine(last, prevSub);
    if (k.price_outlier !== true && amt >= 0.01) prevSub = t;
    last = { t, relP, p, amt, n: 1, side: k.trade_type, dust: amt < 0.01, tEnd: t, mk, outlier: k.price_outlier === true };
  }
  if (last) printLine(last, prevSub);
  function printLine(l, prevSubT) {
    const idle = prevSubT != null ? `｜距上笔足额 ${((l.tEnd - prevSubT) / 1000).toFixed(1)}s` : '';
    const span = l.n > 1 ? `×${l.n}(${((l.tEnd - l.t) / 1000).toFixed(1)}s)` : '';
    console.log(`    ${rel(new Date(l.t).toISOString()).padStart(7)} ${l.side === 'sell' ? '卖' : l.side === 'buy' ? '买' : String(l.side || '?').padEnd(2)} ${pct(l.relP).padStart(7)} ${l.p.toExponential(2)} ${f(l.amt, 4).padStart(7)}B${span}${l.dust ? ' 尘' : ''}${l.outlier ? ' 离群' : ''}${idle}${l.mk ? ' ' + l.mk : ''}`);
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
