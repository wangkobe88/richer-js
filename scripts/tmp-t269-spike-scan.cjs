#!/usr/bin/env node
/**
 * T269·快速高拉卖一卡·只读扫描（一次性 tmp 脚本；182 跑）——用户看缺省臂实验 c1f5ccc9 的 너드 캣 0xe7e8…7777：
 * 「在 16:49:17 算是一个快速高拉点位，这个点位能不能识别出来，卖一卡」（2026-11-30）。现行「尖刺上涨」腿=chg5Pct >= 30 ∧
 * profitPercent >= 20 → 卖 1 卡；该票那波是 10 秒 +37 个点、chg5 最高约 +21.6%，没过 30 线。
 *
 * 做法：某实验每张成交票，持仓期内逐 tick（wss_price_ticks，剔 price_outlier 与 <0.01 B 的尘 tick——FA 价格链同样不看尘 tick）
 *   按「N 秒前最后一笔可靠价」算 chg5 / chg10 / chg30 与浮盈 pp；各候选判据取**持仓期内首次成立**的 tick 作为识别点，
 *   模拟「确认窗 1500ms 后第一个 tick 卖 1 卡」，与「这张卡随最后的离场一起卖」做静态对比：
 *     Δ = 每卡 0.05 B × (识别卖出价 / 买入价 − 末笔离场价 / 买入价)
 *   并记录识别点之后的走势（+30s / +60s 浮盈、120s 内最高浮盈、距峰回撤）。⚠这是扫描不是引擎对拍：不考虑卖了 1 卡之后
 *   其余卖腿的行为变化（尖刺腿冷却、收益100%止盈次数、卡数变化）——结论以引擎 A/B 为准，扫描只用来挑候选判据与量级。
 * 用法：node scripts/tmp-t269-spike-scan.cjs <实验id> [--token <地址>] [--min-hold 10] [--per-card 0.05]
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const argv = process.argv.slice(2);
const EXP = argv[0];
const argOf = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
const ONLY = String(argOf('--token', '')).toLowerCase();
const MIN_HOLD = Number(argOf('--min-hold', 10)); // 买入后至少持有 N 秒才开始找识别点（避开入场瞬间）
const PER_CARD = Number(argOf('--per-card', 0.05));
const CONFIRM_MS = 1500; // 尖刺腿确认窗冻结时长
const TRACE = String(argOf('--trace', '')).split(',').map(Number); // --trace <起秒>,<止秒>：单票逐 tick 表
const DUST = 0.01;
if (!EXP) { console.error('用法：node scripts/tmp-t269-spike-scan.cjs <实验id> [--token <地址>] [--min-hold 10] [--per-card 0.05]'); process.exit(2); }

/** 候选判据（全部 as-of 可算：滚动 5/10/30 秒涨幅 + 当前浮盈 + 10 秒浮盈增量） */
const CANDS = [
  { id: 'C0', txt: '现行尖刺腿：chg5≥30 ∧ pp≥20', hit: (f) => f.chg5 >= 30 && f.pp >= 20 },
  { id: 'C1', txt: 'chg5≥15 ∧ pp≥50', hit: (f) => f.chg5 >= 15 && f.pp >= 50 },
  { id: 'C2', txt: 'chg10≥15 ∧ pp≥50', hit: (f) => f.chg10 >= 15 && f.pp >= 50 },
  { id: 'C3', txt: 'chg10≥20 ∧ pp≥30', hit: (f) => f.chg10 >= 20 && f.pp >= 30 },
  { id: 'C4', txt: 'chg5≥20 ∧ pp≥40', hit: (f) => f.chg5 >= 20 && f.pp >= 40 },
  { id: 'C5', txt: '10s 浮盈增 ≥25 点 ∧ pp≥50', hit: (f) => (f.pp - f.pp10) >= 25 && f.pp >= 50 },
  { id: 'C6', txt: '10s 浮盈增 ≥20 点 ∧ pp≥30', hit: (f) => (f.pp - f.pp10) >= 20 && f.pp >= 30 },
  { id: 'C7', txt: 'chg10≥10 ∧ pp≥80', hit: (f) => f.chg10 >= 10 && f.pp >= 80 },
];
const f4 = (x) => (Number.isFinite(x) ? x.toFixed(4) : '—');
const pct = (x, n = 1) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) + '%' : '—');
const med = (arr) => { if (!arr.length) return NaN; const a = [...arr].sort((x, y) => x - y); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2; };
const avg = (arr) => (arr.length ? arr.reduce((x, y) => x + y, 0) / arr.length : NaN);

async function ticksOf(db, tok) {
  const out = []; let cur = null;
  for (;;) {
    let q = db.from('wss_price_ticks').select('id, trade_type, price_bnb, bnb_amount, block_time, price_outlier').eq('token_address', tok).order('id', { ascending: true }).limit(1000);
    if (cur) q = q.gt('id', cur);
    const r = await q; if (r.error) throw new Error(r.error.message);
    const rows = r.data || []; out.push(...rows); if (rows.length < 1000) break; cur = rows[rows.length - 1].id;
  }
  out.sort((a, b) => new Date(a.block_time) - new Date(b.block_time) || Number(a.id) - Number(b.id));
  return out;
}

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const tr = await db.from('trades').select('id, token_address, token_symbol, trade_direction, input_amount, output_amount, unit_price, created_at, success').eq('experiment_id', EXP);
  if (tr.error) throw new Error(tr.error.message);
  const byTok = {};
  for (const t of tr.data || []) {
    if (t.success !== true) continue;
    const a = String(t.token_address).toLowerCase();
    if (ONLY && !a.startsWith(ONLY)) continue;
    const P = byTok[a] = byTok[a] || { sym: t.token_symbol, buy: null, sells: [] };
    if (t.trade_direction === 'buy') { if (!P.buy || t.created_at < P.buy.created_at) P.buy = t; } else P.sells.push(t);
  }
  const toks = Object.entries(byTok).filter(([, P]) => P.buy && P.sells.length);
  const events = {}; for (const c of CANDS) events[c.id] = [];
  let nNoTicks = 0;
  for (const [tok, P] of toks) {
    const ticks = await ticksOf(db, tok);
    const tBuy = new Date(P.buy.created_at).getTime();
    const buyP = Number(P.buy.unit_price);
    P.sells.sort((x, y) => x.created_at.localeCompare(y.created_at));
    const lastSell = P.sells[P.sells.length - 1];
    const tExit = new Date(lastSell.created_at).getTime();
    const rExit = Number(lastSell.unit_price) / buyP; // 末笔离场价 / 买入价（成交价同一量纲）
    // 可靠价序列：剔 price_outlier 与尘 tick
    const rel = ticks.filter((k) => k.price_outlier !== true && Number(k.price_bnb) > 0 && Number(k.bnb_amount) >= DUST).map((k) => ({ t: new Date(k.block_time).getTime(), p: Number(k.price_bnb) }));
    const base = rel.find((k) => k.t >= tBuy - 2000);
    if (!base || !(buyP > 0) || !(rExit > 0)) { nNoTicks++; continue; }
    const ref = (i, winMs) => { // N 秒前最后一笔可靠价
      const lim = rel[i].t - winMs; let j = i - 1;
      while (j >= 0 && rel[j].t > lim) j--;
      return j >= 0 ? rel[j].p : NaN;
    };
    const ppAt = (i) => (rel[i].p / base.p - 1) * 100;
    const found = {};
    for (let i = 0; i < rel.length; i++) {
      const t = rel[i].t;
      if (t < tBuy + MIN_HOLD * 1000) continue;
      if (t > tExit) break;
      const p5 = ref(i, 5000); const p10 = ref(i, 10000); const p30 = ref(i, 30000);
      const p = rel[i].p;
      const f = { pp: ppAt(i), chg5: p5 > 0 ? (p / p5 - 1) * 100 : NaN, chg10: p10 > 0 ? (p / p10 - 1) * 100 : NaN, chg30: p30 > 0 ? (p / p30 - 1) * 100 : NaN,
        pp10: p10 > 0 ? (p10 / base.p - 1) * 100 : NaN };
      for (const c of CANDS) {
        if (found[c.id]) continue;
        let hit = false; try { hit = c.hit(f) === true; } catch (_e) { hit = false; }
        if (!hit) continue;
        // 模拟确认窗：1500ms 后（且不晚于离场）第一个可靠 tick 的价格
        let k = i; while (k < rel.length && rel[k].t < t + CONFIRM_MS) k++;
        let kExec = k; while (kExec < rel.length - 1 && kExec < i + 4) kExec++; // 至少再见到新 tick 证据（近似：+1 tick）
        const exec = rel[Math.min(Math.max(kExec, k), rel.length - 1)];
        const execOk = exec.t <= tExit;
        const rDetect = exec.p / base.p;
        const after = (ms) => { let j = i; while (j + 1 < rel.length && rel[j + 1].t <= t + ms) j++; return ppAt(j); };
        let mx = -Infinity; for (let j = i; j < rel.length && rel[j].t <= t + 120000; j++) mx = Math.max(mx, ppAt(j));
        found[c.id] = { sym: P.sym, tok, rel: (t - tBuy) / 1000, pp: f.pp, chg5: f.chg5, chg10: f.chg10, chg30: f.chg30, pp10: f.pp10,
          sellPp: execOk ? (rDetect - 1) * 100 : NaN, pp30: after(30000), pp60: after(60000), max120: mx,
          exitRel: (tExit - tBuy) / 1000, exitPp: (rExit - 1) * 100, delta: execOk ? PER_CARD * (rDetect - rExit) : NaN };
      }
    }
    for (const c of CANDS) if (found[c.id]) events[c.id].push(found[c.id]);
    if (ONLY && TRACE) {
      // 逐 tick 表（--trace <起秒>,<止秒>）：毫秒时刻 / 浮盈 / chg5 / chg10 / 距峰——看各判据在每一笔上成不成立、能连续成立多久
      console.log(`  逐 tick（+${TRACE[0]}s ~ +${TRACE[1]}s；时刻=相对买入的秒数；✓=该 tick 上成立）  C0=chg5≥30∧pp≥20  C2=chg10≥15∧pp≥50  C3=chg10≥20∧pp≥30  C5=10s浮盈增≥25∧pp≥50`);
      for (let i = 0; i < rel.length; i++) {
        const t = rel[i].t; const sec = (t - tBuy) / 1000;
        if (sec < TRACE[0] || sec > TRACE[1]) continue;
        const p5 = ref(i, 5000); const p10 = ref(i, 10000); const p = rel[i].p; const pp = ppAt(i);
        const chg5 = p5 > 0 ? (p / p5 - 1) * 100 : NaN; const chg10 = p10 > 0 ? (p / p10 - 1) * 100 : NaN;
        const pp10 = p10 > 0 ? (p10 / base.p - 1) * 100 : NaN;
        const m = { C0: chg5 >= 30 && pp >= 20, C2: chg10 >= 15 && pp >= 50, C3: chg10 >= 20 && pp >= 30, C5: (pp - pp10) >= 25 && pp >= 50 };
        console.log(`    +${sec.toFixed(2).padStart(7)}s ${rel[i].p.toExponential(3)} pp ${pct(pp).padStart(7)} chg5 ${pct(chg5).padStart(6)} chg10 ${pct(chg10).padStart(6)} 10s前 ${pct(pp10).padStart(7)}  ${Object.entries(m).filter(([, v]) => v).map(([k]) => k).join(' ') || ''}`);
      }
    }
    if (ONLY) {
      console.log(`\n票 ${P.sym} ${tok}｜买入 ${P.buy.created_at.slice(5, 19)} 末笔离场 +${((tExit - tBuy) / 1000).toFixed(0)}s @ ${pct((rExit - 1) * 100)}`);
      for (const c of CANDS) { const e = found[c.id]; console.log(`  ${c.id} ${c.txt} → ${e ? `识别 +${e.rel.toFixed(0)}s 浮盈 ${pct(e.pp)} chg5 ${pct(e.chg5)} chg10 ${pct(e.chg10)} → 窗后卖出价 ${pct(e.sellPp)}｜后 30s ${pct(e.pp30)} 60s ${pct(e.pp60)} 120s 内最高 ${pct(e.max120)}｜Δ ${e.delta >= 0 ? '+' : ''}${f4(e.delta)} B` : '（未识别）'}`); }
    }
  }
  if (ONLY) process.exit(0);
  console.log(`══ 实验 ${EXP.slice(0, 8)}｜成交票 ${toks.length}（无可靠 tick 跳过 ${nNoTicks}）｜识别起点=买入 ${MIN_HOLD}s 后至离场｜确认窗 ${CONFIRM_MS}ms｜每卡 ${PER_CARD} B`);
  console.log('候选 ｜ 票数 ｜ Δ>0 / Δ<0（卖出价高于/低于末笔离场）｜ ΣΔ B ｜ 中位 Δ ｜ 识别点浮盈中位 ｜ 识别后 60s 浮盈中位 ｜ 识别后 120s 内还更高（max120 > 卖出价）的票');
  for (const c of CANDS) {
    const ev = events[c.id]; const ok = ev.filter((e) => Number.isFinite(e.delta));
    const up = ok.filter((e) => e.delta > 1e-9); const dn = ok.filter((e) => e.delta < -1e-9);
    const higher = ok.filter((e) => e.max120 > e.sellPp + 0.5);
    console.log(`${c.id} ${c.txt.padEnd(30, '　')}｜${String(ev.length).padStart(4)} ｜ ${String(up.length).padStart(3)} / ${String(dn.length).padStart(3)}｜${(ok.reduce((x, e) => x + e.delta, 0) >= 0 ? '+' : '') + f4(ok.reduce((x, e) => x + e.delta, 0))}｜${(med(ok.map((e) => e.delta)) >= 0 ? '+' : '') + f4(med(ok.map((e) => e.delta)))}｜${pct(med(ok.map((e) => e.pp)))}｜${pct(med(ok.map((e) => e.pp60)))}｜${higher.length}`);
  }
  // 明细（C2 / C5 / C0）：Δ 排序两端
  for (const id of ['C0', 'C2', 'C5', 'C6']) {
    const ev = events[id].filter((e) => Number.isFinite(e.delta)).sort((x, y) => y.delta - x.delta);
    console.log(`\n── ${id} 明细 ${ev.length} 张（Δ 降序；前 12 / 后 12）`);
    const line = (e) => `  ${(e.delta >= 0 ? '+' : '') + f4(e.delta)}  ${String(e.sym || '').slice(0, 14).padEnd(14)} ${e.tok.slice(0, 6)}…${e.tok.slice(-4)} 识别 +${e.rel.toFixed(0)}s pp ${pct(e.pp)} chg5 ${pct(e.chg5)} chg10 ${pct(e.chg10)} → 卖 ${pct(e.sellPp)}｜后 60s ${pct(e.pp60)} 最高 ${pct(e.max120)}｜实际离场 +${e.exitRel.toFixed(0)}s ${pct(e.exitPp)}`;
    for (const e of ev.slice(0, 12)) console.log(line(e));
    if (ev.length > 24) console.log('  …');
    for (const e of ev.slice(-12)) console.log(line(e));
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
