#!/usr/bin/env node
/**
 * T265 续·下跌止损腿按市值分档扫描（一次性 tmp 脚本；182 跑，只读）：v78 两条下跌止损（A=15s·15% /
 * B=任意腿龄·25%）的成交，按**卖出时刻市值五档**（SPT2 线：<6 / 6~8.1 / 8.1~13.4 / 13.4~27 / ≥27 BNB）
 * 分桶——各档的成交笔数、盈利侧/亏损侧、卖后 30 分钟最高价（tick 级）——给「不同市值范围接纳哪几条腿」
 * 的初始分配提供依据。用户 2026-11-30：「高市值/超高市值的 pointType 可以拒绝这个腿；然后再增加一下
 * 腿龄 ≥30s ∧ 回撤 ≥20% / 25% / 30% 这几个腿，看看让不同市值范围怎么接纳这些腿」。
 * 用法：node scripts/tmp-t265-tier-scan.cjs <实验id>[:臂名] …
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const LINES = { ultra: 27, high: 13.4, mid: 8.1, low: 6 };
const tierOf = (m) => (!(m > 0) ? 'normal' : m >= LINES.ultra ? 'ultra_cap' : m >= LINES.high ? 'high_cap' : m >= LINES.mid ? 'mid_cap' : m >= LINES.low ? 'low_cap' : 'normal');
const ORDER = ['normal', 'low_cap', 'mid_cap', 'high_cap', 'ultra_cap'];
const NAME = { normal: '地板 <6', low_cap: '低 6~8.1', mid_cap: '中等 8.1~13.4', high_cap: '高 13.4~27', ultra_cap: '超高 ≥27' };

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const ticksOf = async (tok) => {
    const out = []; let cur = null;
    for (;;) {
      let q = db.from('wss_price_ticks').select('id,price_bnb,block_time,price_outlier').eq('token_address', tok).order('id', { ascending: true }).limit(1000);
      if (cur) q = q.gt('id', cur);
      const r = await q; if (r.error) throw new Error(r.error.message);
      const rows = r.data || [];
      out.push(...rows.filter((x) => x.price_outlier !== true && Number(x.price_bnb) > 0).map((x) => ({ t: new Date(x.block_time).getTime(), p: Number(x.price_bnb) })));
      if (rows.length < 1000) break;
      cur = rows[rows.length - 1].id;
    }
    return out.sort((a, b) => a.t - b.t);
  };
  const priceAt = (tk, t) => { let lo = 0; let hi = tk.length - 1; let ans = null; while (lo <= hi) { const m = (lo + hi) >> 1; if (tk[m].t <= t) { ans = tk[m].p; lo = m + 1; } else hi = m - 1; } return ans; };
  const maxBetween = (tk, t0, t1) => { let best = null; for (const k of tk) { if (k.t < t0) continue; if (k.t > t1) break; if (best === null || k.p > best) best = k.p; } return best; };
  const med = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };
  for (const arg of process.argv.slice(2)) {
    const [expId, name] = arg.split(':');
    const e = await db.from('experiments').select('config').eq('id', expId).limit(1);
    const cfg = (e.data && e.data[0] && e.data[0].config) || {};
    const p = await db.from('strategy_library').select('name, version, definition').eq('id', cfg.strategyId).limit(1);
    const row = p.data && p.data[0];
    const legs = (row && row.definition.sellLegs) || [];
    const idOf = (legId) => { const i = legs.findIndex((l) => l.id === legId); return i >= 0 ? `sell_${i}_${legs[i].priority || 0}` : null; };
    const A = idOf('downtrendStopA'); const B = idOf('downtrendStopB');
    const sigs = []; let cur = null;
    for (;;) {
      let q = db.from('strategy_signals').select('id, token_address, created_at, executed, metadata').eq('experiment_id', expId).eq('action', 'sell').order('id', { ascending: true }).limit(1000);
      if (cur) q = q.gt('id', cur);
      const r = await q; if (r.error) throw new Error(r.error.message);
      sigs.push(...(r.data || [])); if ((r.data || []).length < 1000) break; cur = r.data[r.data.length - 1].id;
    }
    const ex = sigs.filter((s) => s.executed === true && s.metadata && (s.metadata.strategyId === A || s.metadata.strategyId === B));
    const cache = new Map();
    const acc = {};
    const bump = (leg, tier, side, max30) => {
      const k = `${leg}|${tier}|${side}`;
      const o = acc[k] = acc[k] || { n: 0, pp: [], max30: [], big20: 0, big50: 0, noTick: 0 };
      o.n++; if (max30 === null) o.noTick++; else { o.max30.push(max30); if (max30 >= 20) o.big20++; if (max30 >= 50) o.big50++; }
    };
    let n = 0;
    for (const s of ex) {
      if (++n % 100 === 0) console.log(`  [${name || expId.slice(0, 8)}] ${n}/${ex.length}`);
      const m = s.metadata; const tf = m.trendFactors || {};
      const leg = m.strategyId === A ? 'A(15s·15%)' : 'B(任意·25%)';
      const tier = tierOf(Number(tf.marketCap)); const pp = Number(m.profitPercent);
      const side = Number.isFinite(pp) && pp > 0 ? '盈利侧' : '亏损侧';
      const tok = String(s.token_address).toLowerCase();
      if (!cache.has(tok)) cache.set(tok, await ticksOf(tok));
      const tk = cache.get(tok);
      let max30 = null;
      if (tk.length) { const t = new Date(s.created_at).getTime(); const p0 = priceAt(tk, t); const mx = maxBetween(tk, t, t + 1800e3); if (p0 > 0 && mx) max30 = (mx / p0 - 1) * 100; }
      bump(leg, tier, side, max30);
      bump(leg, tier, '合计', max30);
    }
    console.log(`\n══ ${name || expId.slice(0, 8)}｜${row ? row.name + ' v' + row.version : '?'}｜下跌止损成交 ${ex.length} 笔 ══`);
    console.log('腿 | 市值档 | 侧 | 笔数 | 卖后 30 分钟最高价：中位 | ≥+20% | ≥+50% | (无 tick)');
    for (const leg of ['A(15s·15%)', 'B(任意·25%)']) {
      for (const tier of ORDER) {
        for (const side of ['盈利侧', '亏损侧', '合计']) {
          const o = acc[`${leg}|${tier}|${side}`];
          if (!o || (side !== '合计' && o.n === 0)) continue;
          console.log(`${leg.padEnd(12)} | ${NAME[tier].padEnd(14)} | ${side} | ${String(o.n).padStart(4)} | ${Number.isFinite(med(o.max30)) ? (med(o.max30) >= 0 ? '+' : '') + med(o.max30).toFixed(0) + '%' : '—'} | ${o.big20}（${o.max30.length ? Math.round((o.big20 / o.max30.length) * 100) : 0}%） | ${o.big50}（${o.max30.length ? Math.round((o.big50 / o.max30.length) * 100) : 0}%） | ${o.noTick}`);
        }
      }
    }
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
