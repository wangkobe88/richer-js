#!/usr/bin/env node
/**
 * T265 续·断流止损复盘扫描（一次性 tmp 脚本；182 跑，只读）：某实验里由断流止损腿清仓的票——
 *   A. 卖出时刻「价格跌没跌」（相对买入后峰值）× 卖出点位类型 → 卖后走势（下一笔 tick、+60s/+120s/+300s 价格、
 *      5 分钟内最高/最低）——给「断流但价格没跌应该等一等」定依据（等多久、适用哪些类型）；
 *   B. 卖出前 55s 窗口内「不足额」成交（单笔 <0.01 B，不计入断流足额水位）的笔数与金额分布——
 *      给「没有断流却触发了断流臂」（足额门 0.01 贴线漏计）定依据。
 * 用法：node scripts/tmp-t265-stall-scan.cjs <实验id>
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const EXP = process.argv[2];
if (!EXP) { console.error('用法：node scripts/tmp-t265-stall-scan.cjs <实验id>'); process.exit(2); }
const TYPES = ['normal', 'low_cap', 'mid_cap', 'high_cap', 'ultra_cap'];
const pct = (x, n = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) + '%' : '—');
const med = (a) => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : NaN; };
const avg = (a) => { const v = a.filter(Number.isFinite); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : NaN; };
const share = (a, f) => { const v = a.filter(Number.isFinite); return v.length ? (v.filter(f).length / v.length) * 100 : NaN; };

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const pageAll = async (make) => { const out = []; let cur = null; for (;;) { let q = make().order('id', { ascending: true }).limit(1000); if (cur) q = q.gt('id', cur); const r = await q; if (r.error) throw new Error(r.error.message); out.push(...(r.data || [])); if ((r.data || []).length < 1000) break; cur = r.data[r.data.length - 1].id; } return out; };
  const e = await db.from('experiments').select('config').eq('id', EXP).limit(1);
  const cfg = (e.data && e.data[0] && e.data[0].config) || {};
  const p = await db.from('strategy_library').select('definition').eq('id', cfg.strategyId).limit(1);
  const legs = (p.data && p.data[0] && p.data[0].definition.sellLegs) || [];
  const stallIdx = legs.findIndex((l) => l.id === 'stallStop');
  const STALL_ID = `sell_${stallIdx}_${legs[stallIdx] && legs[stallIdx].priority}`;
  const sigs = await pageAll(() => db.from('strategy_signals').select('id, token_address, created_at, metadata').eq('experiment_id', EXP).eq('action', 'sell').eq('executed', true));
  const stall = sigs.filter((s) => s.metadata && s.metadata.strategyId === STALL_ID);
  const trades = await pageAll(() => db.from('trades').select('token_address, trade_direction, created_at, success').eq('experiment_id', EXP).eq('trade_direction', 'buy'));
  const buyAt = new Map(trades.filter((t) => t.success === true).map((t) => [String(t.token_address).toLowerCase(), new Date(t.created_at).getTime()]));
  console.log(`实验 ${EXP.slice(0, 8)}｜断流止损成交 ${stall.length} 笔`);
  const acc = {}; const bump = (k) => (acc[k] = acc[k] || { n: 0, dd: [], next: [], f60: [], f120: [], f300: [], mx: [], mn: [], waitNext: [], sub: [] });
  const ddBucket = (dd) => (dd >= -3 ? '①未跌(回撤≤3%)' : dd >= -10 ? '②小跌(3~10%)' : '③已跌(>10%)');
  const SUB_BUCKETS = [[0, 0.001], [0.001, 0.003], [0.003, 0.005], [0.005, 0.01]];
  const subHist = SUB_BUCKETS.map(() => 0); let subTokens = 0; let subTokensOnlySub = 0;
  let n = 0;
  for (const s of stall) {
    if (++n % 50 === 0) console.log(`  …${n}/${stall.length}`);
    const tok = String(s.token_address).toLowerCase();
    const t0 = buyAt.get(tok); const ts = new Date(s.created_at).getTime();
    if (!t0) continue;
    const ticks = await pageAll(() => db.from('wss_price_ticks').select('id, trade_type, price_bnb, bnb_amount, block_time, price_outlier').eq('token_address', tok));
    const tk = ticks.filter((k) => k.price_outlier !== true && Number(k.price_bnb) > 0).map((k) => ({ t: new Date(k.block_time).getTime(), p: Number(k.price_bnb), a: Number(k.bnb_amount), side: k.trade_type })).sort((a, b) => a.t - b.t);
    if (!tk.length) continue;
    const hold = tk.filter((k) => k.t >= t0 - 2000 && k.t <= ts);
    if (!hold.length) continue;
    const last = hold[hold.length - 1];
    const peak = hold.reduce((m, k) => Math.max(m, k.p), 0);
    const dd = (last.p / peak - 1) * 100;
    const type = (s.metadata.sellPointType && s.metadata.sellPointType.type) || '?';
    // 卖前 55s 窗内的不足额成交
    const pre = tk.filter((k) => k.t > ts - 55000 && k.t <= ts);
    const sub = pre.filter((k) => k.a < 0.01 && k.a > 0);
    if (sub.length) { subTokens++; if (pre.every((k) => k.a < 0.01) === false || true) {} }
    for (const k of sub) { const i = SUB_BUCKETS.findIndex(([lo, hi]) => k.a >= lo && k.a < hi); if (i >= 0) subHist[i]++; }
    if (pre.length && pre.every((k) => k.a < 0.01)) subTokensOnlySub++;
    // 卖后走势
    const after = tk.filter((k) => k.t > ts);
    const nx = after[0];
    const at = (ms) => { const k = after.find((x) => x.t >= ts + ms); return k ? (k.p / last.p - 1) * 100 : NaN; };
    const win = after.filter((k) => k.t <= ts + 300e3);
    const mx = win.length ? (Math.max(...win.map((k) => k.p)) / last.p - 1) * 100 : NaN;
    const mn = win.length ? (Math.min(...win.map((k) => k.p)) / last.p - 1) * 100 : NaN;
    for (const key of [`${type}|${ddBucket(dd)}`, `${type}|全部`, `全部|${ddBucket(dd)}`, '全部|全部']) {
      const o = bump(key);
      o.n++; o.dd.push(dd);
      o.next.push(nx ? (nx.p / last.p - 1) * 100 : NaN);
      o.waitNext.push(nx ? (nx.t - ts) / 1000 : NaN);
      o.f60.push(at(60e3)); o.f120.push(at(120e3)); o.f300.push(at(300e3)); o.mx.push(mx); o.mn.push(mn);
    }
    const o = bump(`${type}|${ddBucket(dd)}`); o.sub.push(sub.length);
  }
  console.log('\n═══ A. 断流止损卖出时刻「跌没跌」× 类型 → 卖后走势（价格=相对卖出价；下一笔=卖出后首笔 tick）═══');
  console.log('类型 | 桶 | 票数 | 回撤中位 | 下一笔：中位 / ≤−3%占比 / ≥+3%占比 / 等待中位 | +60s 中位 | +120s 中位 | +5min 中位 | 5min 内 最高中位 / 最低中位 | 5min 内最低 ≤−5% 占比');
  const order = ['全部', ...TYPES];
  for (const t of order) {
    for (const b of ['①未跌(回撤≤3%)', '②小跌(3~10%)', '③已跌(>10%)', '全部']) {
      const o = acc[`${t}|${b}`]; if (!o || !o.n) continue;
      console.log(`${t.padEnd(9)} | ${b.padEnd(12)} | ${String(o.n).padStart(4)} | ${pct(med(o.dd)).padStart(7)} | ${pct(med(o.next)).padStart(7)} / ${share(o.next, (v) => v <= -3).toFixed(0).padStart(3)}% / ${share(o.next, (v) => v >= 3).toFixed(0).padStart(3)}% / ${(med(o.waitNext)).toFixed(0).padStart(5)}s | ${pct(med(o.f60)).padStart(7)} | ${pct(med(o.f120)).padStart(7)} | ${pct(med(o.f300)).padStart(7)} | ${pct(med(o.mx)).padStart(7)} / ${pct(med(o.mn)).padStart(7)} | ${share(o.mn, (v) => v <= -5).toFixed(0).padStart(3)}%`);
    }
  }
  console.log(`\n═══ B. 卖出前 55s 窗口内的不足额成交（单笔 <0.01 B，不计入断流足额水位）═══`);
  console.log(`有不足额成交的票 ${subTokens} 张（其中窗口内「只有不足额成交」=没有足额成交的 ${subTokensOnlySub} 张）/ ${stall.length}`);
  SUB_BUCKETS.forEach(([lo, hi], i) => console.log(`  单笔 [${lo}, ${hi}) B：${subHist[i]} 笔`));
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
