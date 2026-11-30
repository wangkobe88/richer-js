#!/usr/bin/env node
/**
 * T269·直线砸盘·只读扫描（一次性 tmp 脚本；182 跑）——用户「这种作弊倾向的直线砸盘，不要被强下跌趋势门过滤」
 * （2026-11-30，牛牛 0x115f…7777：一笔 1.27B 卖单把价格从 +62.5% 砸到 +18.2%，下跌止损 B/F/A 被第六门拦下）。
 *
 * 做法：某实验每张成交票，持仓期内（买入 10s 后到离场）逐可靠 tick，取「近 60s 内最高价」为峰；价格自峰下跌 ≥ D% 的
 *   **首次穿越**记一次「回撤事件」，速度 = 峰到穿越的秒数（≈下跌腿起点后多久砸出 D%——直线砸盘=速度很快）。
 *   每个事件记录：速度桶 / 穿越时浮盈 / 穿越后 +10s·+30s·+60s 相对穿越价的涨跌 / 大单（单笔卖 ≥0.5B）/ 事件附近 ±5s 内
 *   有没有被第六门（strong_downtrend_hold）拦过的下跌止损信号 / 该票实际离场。
 *   静态对比「在事件处（确认窗后第一个 tick）全部卖出」vs「实际离场」：Δ = 0.2 B × (事件卖出价 / 实际离场价 − 1)。
 * ⚠扫描不是引擎对拍：只用来挑窗口（峰到穿越几秒算「直线」）与量级，结论以引擎 A/B 为准。
 * 用法：node scripts/tmp-t269-dump-scan.cjs <实验id> [--depth 25] [--token <地址前缀>]
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const argv = process.argv.slice(2);
const EXP = argv[0];
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const ONLY = String(argOf('--token', '')).toLowerCase();
const DEPTH = Number(argOf('--depth', 25));
if (!EXP) { console.error('用法：node scripts/tmp-t269-dump-scan.cjs <实验id> [--depth 25] [--token <地址前缀>]'); process.exit(2); }
const f4 = (x) => (Number.isFinite(x) ? x.toFixed(4) : '—');
const pct = (x, n = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) + '%' : '—');
const med = (arr) => { const a = arr.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? (a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2) : NaN; };
const SPEEDS = [[0, 3, '≤3s'], [3, 5, '(3,5]s'], [5, 10, '(5,10]s'], [10, 15, '(10,15]s'], [15, 30, '(15,30]s'], [30, 1e9, '>30s']];
const bucket = (s) => { const b = SPEEDS.find(([lo, hi]) => s > lo && s <= hi) || SPEEDS[0]; return b[2]; };

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const tr = await db.from('trades').select('token_address, token_symbol, trade_direction, input_amount, output_amount, unit_price, created_at, success').eq('experiment_id', EXP);
  if (tr.error) throw new Error(tr.error.message);
  const byTok = {};
  for (const t of tr.data || []) {
    if (t.success !== true) continue;
    const a = String(t.token_address).toLowerCase();
    if (ONLY && !a.startsWith(ONLY)) continue;
    const P = byTok[a] = byTok[a] || { sym: t.token_symbol, buy: null, sells: [] };
    if (t.trade_direction === 'buy') { if (!P.buy || t.created_at < P.buy.created_at) P.buy = t; } else P.sells.push(t);
  }
  const events = []; let nTok = 0;
  for (const [tok, P] of Object.entries(byTok)) {
    if (!P.buy || !P.sells.length) continue;
    // 被第六门拦过的下跌止损信号时刻（毫秒）
    const sg = await db.from('strategy_signals').select('created_at, metadata').eq('experiment_id', EXP).eq('token_address', tok).eq('action', 'sell');
    const blockedAt = (sg.data || []).filter((s) => { const m = s.metadata || {}; return m.execution_status === 'blocked' && m.sellGateLayer && m.sellGateLayer.primary && m.sellGateLayer.primary.code === 'strong_downtrend_hold'; }).map((s) => new Date(s.created_at).getTime());
    const ticks = []; let cur = null;
    for (;;) {
      let q = db.from('wss_price_ticks').select('id, trade_type, price_bnb, bnb_amount, block_time, price_outlier').eq('token_address', tok).order('id', { ascending: true }).limit(1000);
      if (cur) q = q.gt('id', cur);
      const r = await q; if (r.error) throw new Error(r.error.message);
      const rows = r.data || []; ticks.push(...rows); if (rows.length < 1000) break; cur = rows[rows.length - 1].id;
    }
    const tBuy = new Date(P.buy.created_at).getTime();
    const buyP = Number(P.buy.unit_price);
    P.sells.sort((x, y) => x.created_at.localeCompare(y.created_at));
    const lastSell = P.sells[P.sells.length - 1];
    const tExit = new Date(lastSell.created_at).getTime();
    const rExit = Number(lastSell.unit_price) / buyP;
    const rel = ticks.filter((k) => k.price_outlier !== true && Number(k.price_bnb) > 0 && Number(k.bnb_amount) >= 0.01)
      .map((k) => ({ t: new Date(k.block_time).getTime(), p: Number(k.price_bnb), a: Number(k.bnb_amount), side: k.trade_type }))
      .sort((x, y) => x.t - y.t);
    const base = rel.find((k) => k.t >= tBuy - 2000);
    if (!base || !(buyP > 0) || !(rExit > 0)) continue;
    nTok++;
    let armed = true; // 回撤 < D/2 时重新武装（同一波回撤只记首次穿越）
    for (let i = 0; i < rel.length; i++) {
      const t = rel[i].t;
      if (t < tBuy + 10000) continue;
      if (t > tExit) break;
      let pk = null; for (let j = i; j >= 0 && rel[j].t >= t - 60000; j--) if (!pk || rel[j].p > pk.p) pk = rel[j];
      if (!pk) continue;
      const dd = (1 - rel[i].p / pk.p) * 100;
      if (dd < DEPTH / 2) { armed = true; continue; }
      if (dd < DEPTH || !armed) continue;
      armed = false;
      const speed = (t - pk.t) / 1000;
      // 模拟确认窗后卖出：1500ms 后第一个可靠 tick
      let k = i; while (k + 1 < rel.length && rel[k].t < t + 1500) k++;
      k = Math.min(k + 1, rel.length - 1);
      const exec = rel[k];
      const execOk = exec.t <= tExit;
      const at = (ms) => { let j = i; while (j + 1 < rel.length && rel[j + 1].t <= t + ms) j++; return (rel[j].p / rel[i].p - 1) * 100; };
      let bigSell = 0; for (let j = i; j >= 0 && rel[j].t >= pk.t; j--) if (rel[j].side === 'sell' && rel[j].a >= 0.5) bigSell += rel[j].a;
      let sellBnb = 0; let buyBnb = 0; for (let j = i; j >= 0 && rel[j].t >= t - 10000; j--) { if (rel[j].side === 'sell') sellBnb += rel[j].a; else buyBnb += rel[j].a; }
      events.push({ sym: P.sym, tok, speed, pp: (rel[i].p / base.p - 1) * 100, dd, f10: at(10000), f30: at(30000), f60: at(60000),
        bigSell, oneSided: buyBnb * 5 <= sellBnb, gated: blockedAt.some((b) => Math.abs(b - t) <= 5000),
        exitRel: (tExit - tBuy) / 1000, exitPp: (rExit - 1) * 100, baseP: base.p, execP: exec.p, execOk,
        delta: execOk ? 0.2 * (exec.p / (rExit * base.p) - 1) : NaN });
    }
  }
  const summary = (list, title) => {
    const ok = list.filter((e) => Number.isFinite(e.delta));
    const up = ok.filter((e) => e.delta > 1e-9); const dn = ok.filter((e) => e.delta < -1e-9);
    console.log(`${title.padEnd(22)} 事件 ${String(list.length).padStart(3)}（票 ${new Set(list.map((e) => e.tok)).size}）｜其中被第六门拦过 ${list.filter((e) => e.gated).length}｜全卖于事件 vs 实际离场：好 ${String(up.length).padStart(2)} / 差 ${String(dn.length).padStart(2)} Σ${(ok.reduce((x, e) => x + e.delta, 0) >= 0 ? '+' : '') + f4(ok.reduce((x, e) => x + e.delta, 0))}｜穿越后 30s 中位 ${pct(med(list.map((e) => e.f30)))} 60s 中位 ${pct(med(list.map((e) => e.f60)))}｜单边出货占比 ${(100 * list.filter((e) => e.oneSided).length / Math.max(1, list.length)).toFixed(0)}%`);
  };
  console.log(`══ 实验 ${EXP.slice(0, 8)}｜成交票 ${nTok}｜回撤事件=价格自近 60s 峰下跌 ≥${DEPTH}% 的首次穿越｜峰到穿越的秒数=速度`);
  for (const [, , name] of SPEEDS) summary(events.filter((e) => bucket(e.speed) === name), `速度 ${name}`);
  summary(events.filter((e) => e.speed <= 5), '合计 速度 ≤5s');
  summary(events.filter((e) => e.speed <= 3), '合计 速度 ≤3s');
  summary(events.filter((e) => e.speed <= 5 && e.oneSided), '≤5s ∧ 单边出货');
  summary(events.filter((e) => e.speed <= 5 && e.bigSell >= 0.5), '≤5s ∧ 有 ≥0.5B 大单');
  summary(events.filter((e) => e.speed <= 5 && e.gated), '≤5s ∧ 被第六门拦过');
  summary(events.filter((e) => e.speed <= 5 && e.pp >= 0), '≤5s ∧ 穿越时仍盈利');
  summary(events.filter((e) => e.speed > 5), '合计 速度 >5s');
  console.log('\n── ≤5s ∧ 被第六门拦过 的明细（Δ 降序）');
  for (const e of events.filter((x) => x.speed <= 5 && x.gated).sort((x, y) => y.delta - x.delta)) {
    console.log(`  ${(e.delta >= 0 ? '+' : '') + f4(e.delta)}  ${String(e.sym || '').slice(0, 12).padEnd(12)} ${e.tok.slice(0, 6)}…${e.tok.slice(-4)} 速度 ${e.speed.toFixed(1)}s 穿越浮盈 ${pct(e.pp)}（峰后跌 ${e.dd.toFixed(1)}%）→ 窗后卖价相对买入 ${pct((e.execP / e.baseP - 1) * 100)}｜后 30s ${pct(e.f30)} 60s ${pct(e.f60)}｜大单 ${e.bigSell.toFixed(2)}B 单边=${e.oneSided ? '是' : '否'}｜实际离场 +${e.exitRel.toFixed(0)}s ${pct(e.exitPp)}`);
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
