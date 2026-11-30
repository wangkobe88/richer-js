#!/usr/bin/env node
/**
 * T265 续·断流止损复盘扫描 2（一次性 tmp 脚本；182 跑，只读）：某实验里由断流止损腿清仓的票，按两种切面看卖后走势——
 *   C. 卖前 55s 窗口内最大单笔成交额分桶（无成交 / <0.003 / [0.003,0.005) / [0.005,0.01)——都不足额、不计入断流水位）
 *      → 这些「不足额但有成交」的票卖后是不是更好（足额门 0.01 贴线漏计的代价）；
 *   D. 卖出时刻未跌（回撤≤3%）的票，按「末笔足额 tick 方向」「末笔足额 tick 距卖出秒数」切 → 哪些形状等一等更划算。
 * 用法：node scripts/tmp-t265-stall-scan2.cjs <实验id>
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const EXP = process.argv[2];
if (!EXP) { console.error('用法：node scripts/tmp-t265-stall-scan2.cjs <实验id>'); process.exit(2); }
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
  const sigs = await pageAll(() => db.from('strategy_signals').select('token_address, created_at, metadata').eq('experiment_id', EXP).eq('action', 'sell').eq('executed', true));
  const stall = sigs.filter((s) => s.metadata && s.metadata.strategyId === STALL_ID);
  const trades = await pageAll(() => db.from('trades').select('token_address, created_at, success').eq('experiment_id', EXP).eq('trade_direction', 'buy'));
  const buyAt = new Map(trades.filter((t) => t.success === true).map((t) => [String(t.token_address).toLowerCase(), new Date(t.created_at).getTime()]));
  const acc = {}; const bump = (k) => (acc[k] = acc[k] || { n: 0, dd: [], next: [], f60: [], f120: [], f300: [], mx: [], mn: [] });
  const put = (k, m) => { const o = bump(k); o.n++; for (const key of Object.keys(m)) o[key].push(m[key]); };
  const ROW = (o) => `${String(o.n).padStart(4)} | ${pct(med(o.dd)).padStart(7)} | ${pct(med(o.next)).padStart(7)} / ${share(o.next, (v) => v <= -3).toFixed(0).padStart(3)}% / ${share(o.next, (v) => v >= 3).toFixed(0).padStart(3)}% | ${pct(med(o.f60)).padStart(7)} | ${pct(med(o.f120)).padStart(7)} | ${pct(med(o.f300)).padStart(7)} | ${pct(avg(o.f300)).padStart(7)} | ${pct(med(o.mx)).padStart(7)} / ${pct(med(o.mn)).padStart(7)} | ${share(o.mn, (v) => v <= -5).toFixed(0).padStart(3)}%`;
  const HEAD = '桶 | 票数 | 回撤中位 | 下一笔 中位/≤−3%/≥+3% | +60s | +120s | +5min 中位 | +5min 均值 | 5min 最高/最低 中位 | 5min 内 ≤−5% 占比';
  let n = 0;
  for (const s of stall) {
    if (++n % 50 === 0) console.log(`  …${n}/${stall.length}`);
    const tok = String(s.token_address).toLowerCase();
    const t0 = buyAt.get(tok); const ts = new Date(s.created_at).getTime();
    if (!t0) continue;
    const ticks = await pageAll(() => db.from('wss_price_ticks').select('id, trade_type, price_bnb, bnb_amount, block_time, price_outlier').eq('token_address', tok));
    const tk = ticks.filter((k) => k.price_outlier !== true && Number(k.price_bnb) > 0).map((k) => ({ t: new Date(k.block_time).getTime(), p: Number(k.price_bnb), a: Number(k.bnb_amount), side: k.trade_type })).sort((a, b) => a.t - b.t);
    const hold = tk.filter((k) => k.t >= t0 - 2000 && k.t <= ts);
    if (!hold.length) continue;
    const last = hold[hold.length - 1];
    const peak = hold.reduce((m, k) => Math.max(m, k.p), 0);
    const dd = (last.p / peak - 1) * 100;
    const after = tk.filter((k) => k.t > ts);
    const nx = after[0];
    const at = (ms) => { const k = after.find((x) => x.t >= ts + ms); return k ? (k.p / last.p - 1) * 100 : NaN; };
    const win = after.filter((k) => k.t <= ts + 300e3);
    const m = { dd, next: nx ? (nx.p / last.p - 1) * 100 : NaN, f60: at(60e3), f120: at(120e3), f300: at(300e3),
      mx: win.length ? (Math.max(...win.map((k) => k.p)) / last.p - 1) * 100 : NaN, mn: win.length ? (Math.min(...win.map((k) => k.p)) / last.p - 1) * 100 : NaN };
    // C：卖前 55s 窗内最大单笔
    const pre = tk.filter((k) => k.t > ts - 55000 && k.t <= ts && k.a > 0);
    const mx = pre.length ? Math.max(...pre.map((k) => k.a)) : 0;
    const c = !pre.length ? 'C1 窗内零成交' : mx < 0.003 ? 'C2 窗内最大单笔 <0.003' : mx < 0.005 ? 'C3 窗内最大单笔 [0.003,0.005)' : 'C4 窗内最大单笔 [0.005,0.01)';
    put(c, m);
    if (dd >= -3) {
      // D：未跌票——末笔 tick 方向 / 末笔足额方向 / 末笔距今
      const d1 = `D1 末笔方向=${last.side === 'buy' ? '买' : last.side === 'sell' ? '卖' : '?'}`;
      put(d1, m);
      const lastSub = [...hold].reverse().find((k) => k.a >= 0.01);
      const d2 = `D2 末笔足额方向=${lastSub ? (lastSub.side === 'buy' ? '买' : lastSub.side === 'sell' ? '卖' : '?') : '无'}`;
      put(d2, m);
      const age = (ts - last.t) / 1000;
      put(`D3 末笔距今 ${age <= 56 ? '≤56s（贴窗）' : age <= 70 ? '57~70s' : '>70s'}`, m);
      const lastBuy = [...hold].reverse().find((k) => k.side === 'buy');
      const ageBuy = lastBuy ? (ts - lastBuy.t) / 1000 : NaN;
      put(`D4 末笔买入距今 ${!Number.isFinite(ageBuy) ? '无买入' : ageBuy <= 60 ? '≤60s' : ageBuy <= 120 ? '61~120s' : '>120s'}`, m);
      const peakAge = (ts - hold.reduce((best, k) => (k.p >= best.p ? k : best), hold[0]).t) / 1000;
      put(`D5 峰值距今 ${peakAge <= 10 ? '≤10s' : peakAge <= 30 ? '11~30s' : '>30s'}`, m);
    }
  }
  const show = (title, keys) => { console.log(`\n═══ ${title} ═══\n${HEAD}`); for (const k of keys) if (acc[k] && acc[k].n) console.log(`${k.padEnd(26)} | ${ROW(acc[k])}`); };
  show('C. 卖前 55s 窗内最大单笔成交额（均不足额——不计入断流水位）→ 卖后走势', ['C1 窗内零成交', 'C2 窗内最大单笔 <0.003', 'C3 窗内最大单笔 [0.003,0.005)', 'C4 窗内最大单笔 [0.005,0.01)']);
  show('D. 未跌（回撤≤3%）的断流票切面', Object.keys(acc).filter((k) => k.startsWith('D')).sort());
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
