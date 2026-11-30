#!/usr/bin/env node
/**
 * T265 续·「低活跃度代币断流信号过滤门」数据支持（一次性 tmp 脚本；182 跑，只读）：
 * 用户 2026-11-30：「增加一个低活跃度代币断流信号过滤门，如果代币在买入点位之前，活跃度就很低，那么它的断流在
 * 价格基本不降的前提下，就要宽松些。价格不降低直接过滤断流信号（或者只接纳时间更长的断流卖出，需要数据支持），
 * 价格如果降低明显，则接受断流卖出。」
 *   对实验里全部断流止损成交票：买入信号时刻 30s 活跃度（买点前活跃度）分桶 × 卖出时刻跌没跌 → 卖后走势；
 *   并模拟「断流后再等 N 秒」：等到的价格 vs 立即卖价、等待期内断流是否被新成交打断、打断时价格。
 * 用法：node scripts/tmp-t265-stall-scan3.cjs <实验id>
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const EXP = process.argv[2];
if (!EXP) { console.error('用法：node scripts/tmp-t265-stall-scan3.cjs <实验id>'); process.exit(2); }
const pct = (x, n = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) + '%' : '—');
const med = (a) => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); return v.length ? (v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2) : NaN; };
const avg = (a) => { const v = a.filter(Number.isFinite); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : NaN; };
const share = (a, f) => { const v = a.filter(Number.isFinite); return v.length ? (v.filter(f).length / v.length) * 100 : NaN; };
const WAITS = [30, 60, 120, 180, 300];

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  let buyCur = null;
  const pageAll = async (make) => { const out = []; let cur = null; for (;;) { let q = make().order('id', { ascending: true }).limit(1000); if (cur) q = q.gt('id', cur); const r = await q; if (r.error) throw new Error(r.error.message); out.push(...(r.data || [])); if ((r.data || []).length < 1000) break; cur = r.data[r.data.length - 1].id; } return out; };
  const e = await db.from('experiments').select('config').eq('id', EXP).limit(1);
  const cfg = (e.data && e.data[0] && e.data[0].config) || {};
  const p = await db.from('strategy_library').select('definition').eq('id', cfg.strategyId).limit(1);
  const legs = (p.data && p.data[0] && p.data[0].definition.sellLegs) || [];
  const stallIdx = legs.findIndex((l) => l.id === 'stallStop');
  const STALL_ID = `sell_${stallIdx}_${legs[stallIdx] && legs[stallIdx].priority}`;
  // 买入信号 metadata 很大（门层/买点/TPA 段）——整实验一次拉会吃光内存：按 50 行/页流式投影成小对象后即丢
  const entryAct = new Map();
  for (;;) {
    let q = db.from('strategy_signals').select('id, token_address, metadata').eq('experiment_id', EXP).eq('action', 'buy').eq('executed', true).order('id', { ascending: true }).limit(50);
    if (buyCur) q = q.gt('id', buyCur);
    const r = await q; if (r.error) throw new Error(r.error.message);
    for (const s of r.data || []) {
      const tok = String(s.token_address).toLowerCase();
      if (entryAct.has(tok)) continue;
      const tf = (s.metadata && s.metadata.trendFactors) || {};
      entryAct.set(tok, { act30: Number(tf.actTotalBnb30s), actTraders: Number(tf.actTraders), bpt: (s.metadata.pointType && s.metadata.pointType.type) || null });
    }
    if ((r.data || []).length < 50) break;
    buyCur = r.data[r.data.length - 1].id;
  }
  const sells = await pageAll(() => db.from('strategy_signals').select('token_address, created_at, metadata').eq('experiment_id', EXP).eq('action', 'sell').eq('executed', true));
  const stall = sells.filter((s) => s.metadata && s.metadata.strategyId === STALL_ID);
  const actBucket = (a) => (!Number.isFinite(a) ? '无买入快照' : a < 0.15 ? 'E1 <0.15' : a < 0.3 ? 'E2 [0.15,0.3)' : a < 0.49 ? 'E3 [0.3,0.49)' : a < 1.0 ? 'E4 [0.49,1.0)' : 'E5 ≥1.0');
  const ddBucket = (dd) => (dd >= -3 ? '未跌(回撤≤3%)' : '已跌(回撤>3%)');
  const acc = {}; const bump = (k) => (acc[k] = acc[k] || { n: 0, dd: [], next: [], f300: [], mx: [], mn: [], wait: WAITS.map(() => ({ p: [], broken: 0, bp: [], dropped: 0, none: 0 })) });
  const types = {};
  console.log(`实验 ${EXP.slice(0, 8)}｜断流止损成交 ${stall.length} 笔`);
  let n = 0;
  for (const s of stall) {
    if (++n % 50 === 0) console.log(`  …${n}/${stall.length}`);
    const tok = String(s.token_address).toLowerCase();
    const ts = new Date(s.created_at).getTime();
    const ticks = await pageAll(() => db.from('wss_price_ticks').select('id, trade_type, price_bnb, bnb_amount, block_time, price_outlier').eq('token_address', tok));
    const tk = ticks.filter((k) => k.price_outlier !== true && Number(k.price_bnb) > 0).map((k) => ({ t: new Date(k.block_time).getTime(), p: Number(k.price_bnb), a: Number(k.bnb_amount) })).sort((a, b) => a.t - b.t);
    const hold = tk.filter((k) => k.t <= ts);
    if (!hold.length) continue;
    const last = hold[hold.length - 1];
    // 峰值=卖出前 10 分钟内（买入后近似）
    const peak = hold.filter((k) => k.t >= ts - 600e3).reduce((m, k) => Math.max(m, k.p), 0);
    const dd = (last.p / peak - 1) * 100;
    const en = entryAct.get(tok) || {};
    const bpt = en.bpt || '?'; types[bpt] = (types[bpt] || 0) + 1;
    const after = tk.filter((k) => k.t > ts);
    const nx = after[0];
    const at = (ms) => { const k = after.find((x) => x.t >= ts + ms); return k ? (k.p / last.p - 1) * 100 : NaN; };
    const win = after.filter((k) => k.t <= ts + 300e3);
    const m = { dd, next: nx ? (nx.p / last.p - 1) * 100 : NaN, f300: at(300e3), mx: win.length ? (Math.max(...win.map((k) => k.p)) / last.p - 1) * 100 : NaN, mn: win.length ? (Math.min(...win.map((k) => k.p)) / last.p - 1) * 100 : NaN };
    const keys = [`${actBucket(en.act30)}｜${ddBucket(dd)}`, `${actBucket(en.act30)}｜全部`, `全部｜${ddBucket(dd)}`, '全部｜全部'];
    for (const key of keys) {
      const o = bump(key); o.n++;
      o.dd.push(dd); o.next.push(m.next); o.f300.push(m.f300); o.mx.push(m.mx); o.mn.push(m.mn);
      WAITS.forEach((W, i) => {
        const w = o.wait[i];
        const first = after[0];
        if (!first) { w.none++; return; }
        const k = after.find((x) => x.t >= ts + W * 1000);
        w.p.push(k ? (k.p / last.p - 1) * 100 : NaN);
        if (first.t < ts + W * 1000) { w.broken++; w.bp.push((first.p / last.p - 1) * 100); if ((first.p / peak - 1) * 100 <= -10) w.dropped++; }
      });
    }
  }
  console.log('买点类型分布：' + Object.entries(types).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}×${v}`).join(' ｜ '));
  const ROWH = '桶 | 票数 | 回撤中位 | 下一笔 中位/≤−3%/≥+3% | +5min 中位/均值 | 5min 最高/最低 中位 | 5min 内 ≤−5%';
  const row = (o) => `${String(o.n).padStart(4)} | ${pct(med(o.dd)).padStart(7)} | ${pct(med(o.next)).padStart(7)} / ${share(o.next, (v) => v <= -3).toFixed(0).padStart(3)}% / ${share(o.next, (v) => v >= 3).toFixed(0).padStart(3)}% | ${pct(med(o.f300)).padStart(7)} / ${pct(avg(o.f300)).padStart(7)} | ${pct(med(o.mx)).padStart(7)} / ${pct(med(o.mn)).padStart(7)} | ${share(o.mn, (v) => v <= -5).toFixed(0).padStart(3)}%`;
  console.log(`\n═══ A. 买点前 30s 活跃度（买入信号时刻 actTotalBnb30s）× 卖出时刻跌没跌 → 卖后走势（价格=相对立即卖价）═══\n${ROWH}`);
  for (const k of Object.keys(acc).filter((k) => k.includes('｜') && !k.startsWith('全部')).sort()) if (acc[k].n) console.log(`${k.padEnd(24)} | ${row(acc[k])}`);
  for (const k of ['全部｜未跌(回撤≤3%)', '全部｜已跌(回撤>3%)', '全部｜全部']) if (acc[k] && acc[k].n) console.log(`${k.padEnd(24)} | ${row(acc[k])}`);
  console.log('\n═══ B. 模拟「断流后再等 N 秒」（未跌票；价格=等到时相对立即卖价；打断=等待期内来了新成交〔断流被打破，水位清零〕，其价格=首笔相对立即卖价；深跌=首笔已较峰值低 ≥10%）═══');
  console.log('桶 | 等待 | 有等到价 | 价格中位/均值 | 打断次数 | 打断时价格中位 / ≤−3% / ≥+3% | 打断且已深跌(≥10%) | 5 分钟内无任何成交');
  for (const k of Object.keys(acc).filter((k) => k.includes('未跌') && !k.startsWith('全部')).sort()) {
    const o = acc[k]; if (!o.n) continue;
    WAITS.forEach((W, i) => {
      const w = o.wait[i];
      console.log(`${k.padEnd(22)} | +${String(W).padStart(3)}s | ${String(w.p.length).padStart(3)} | ${pct(med(w.p)).padStart(7)} / ${pct(avg(w.p)).padStart(7)} | ${String(w.broken).padStart(3)} | ${pct(med(w.bp)).padStart(7)} / ${share(w.bp, (v) => v <= -3).toFixed(0).padStart(3)}% / ${share(w.bp, (v) => v >= 3).toFixed(0).padStart(3)}% | ${String(w.dropped).padStart(3)} | ${String(w.none).padStart(3)}`);
    });
  }
  {
    const o = acc['全部｜未跌(回撤≤3%)'];
    if (o) for (const W of WAITS) {
      const i = WAITS.indexOf(W); const w = o.wait[i];
      console.log(`${'【全部未跌票】'.padEnd(20)} | +${String(W).padStart(3)}s | ${String(w.p.length).padStart(3)} | ${pct(med(w.p)).padStart(7)} / ${pct(avg(w.p)).padStart(7)} | ${String(w.broken).padStart(3)} | ${pct(med(w.bp)).padStart(7)} / ${share(w.bp, (v) => v <= -3).toFixed(0).padStart(3)}% / ${share(w.bp, (v) => v >= 3).toFixed(0).padStart(3)}% | ${String(w.dropped).padStart(3)} | ${String(w.none).padStart(3)}`);
    }
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
