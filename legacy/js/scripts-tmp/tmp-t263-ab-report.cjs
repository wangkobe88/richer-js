#!/usr/bin/env node
/**
 * T263 卖腿去抖对拍报告（一次性 tmp 脚本，2026-11-29）：读各臂实验的 strategy_signals + trades（小结果），
 * 汇总 ROI / PnL / 胜率 / 按腿卖出笔数·浮盈·实际等待 / 按腿卖出所得 BNB / 两两票级对比。本地只读可跑。
 *
 * 第一批（集合 pt三窗-steady_trend_climb 090d2d6d，390 票；基底与 t259d-verify 6e064849 同配置；代码 182 worktree af5e0054）：
 *   a0 t263-ab-a0-v77              主包 v77 现状：普通窗 3500ms/5tick/120s（含下跌趋势确认腿）
 *   a2 t263-ab-a2-trendlost1500    只有下跌趋势确认腿 → 1500ms/3tick/60s
 *   a3 t263-ab-a3-trendlost-bypass 下跌趋势确认腿立即卖（v76 行为参照）
 *   a1 t263-ab-a1-ordinary1500     12 条普通窗腿 → 1500ms/3tick/60s
 *   a4 t263-ab-a4-all1500          15 条确认窗腿全 → 1500ms/3tick/60s（探索性）
 *   a5 t263-ab-a5-ordinary-pure1500 12 条普通窗腿 → 1500ms/0tick/60s（纯时间）
 *   a6 t263-ab-a6-ordinary-t3only  12 条普通窗腿 → 3500ms/3tick/120s（只证据门 5→3）
 * 等价性：rep t263-ab-a0rep-v77（a0 同代码重跑）；old t263-parity-v77-oldcode（主包 v77 跑在旧代码 d63d3a53）
 * 第二批（跨窗 w1003：10-03 00:00 ~ 10-05 00:00 全局 48h 窗，基底 t259b-splitbuy-w1003 21d1682b）：w0/w1/w5 = a0/a1/a5 同款包
 * 用法：node scripts/tmp-t263-ab-report.cjs [--set coll|w1003] [--arms a0,a1] [--pairs a1:a0,a2:a0] [--base <实验 id>]
 */
'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });

const SETS = {
  coll: {
    title: '集合 pt三窗-steady_trend_climb（steady 类型持仓）',
    arms: {
      a0: { id: 'f4f89623-cabd-4cdb-8da2-389f2d963413', label: 'v77 现状（普通窗 3500/5/120s）' },
      a2: { id: 'd2f957d4-535b-45e4-8597-986bc871982b', label: '仅下跌趋势确认腿 1500/3/60s' },
      a3: { id: 'f63c3ae7-4a7d-48e7-b19d-4e3139bae66a', label: '下跌趋势确认腿立即卖（v76 参照）' },
      a1: { id: 'b03216ca-51ef-448a-a434-34896f2201a7', label: '12 条普通窗腿 1500/3/60s' },
      a4: { id: '3d3a3f94-d762-4add-a701-8e25770fbb4e', label: '15 条确认窗腿全 1500/3/60s' },
      a5: { id: '8f93a655-3249-4192-bdde-1075e2c8b7eb', label: '12 条普通窗腿 1500/0/60s（纯时间 1.5s）' },
      a6: { id: '91ec98fe-bb12-4129-a0e0-36b8bad8bcb0', label: '12 条普通窗腿 3500/3/120s（只证据门 5→3）' },
      a7: { id: '4546bc1b-d984-4e30-b638-2e7043e8f326', label: '仅下跌趋势确认腿 1500/0/60s（纯时间 1.5s）' },
      rep: { id: '38b7bc5e-b99a-4dad-8d8e-1fced3a9f265', label: 'a0 同代码重跑（噪声底）' },
      old: { id: '06672f75-e9ed-434b-8cff-88b927d98bbd', label: '主包 v77 跑在旧代码 d63d3a53（等价性）' },
    },
    base: '6e064849-043b-4550-9d39-b376a37b38fc',
    baseLabel: 't259d-verify（v76：下跌趋势确认腿旁路，11:38 跑）',
    pairs: [['a2', 'a0', '下跌趋势确认腿 3500/5/120s → 1500/3/60s'], ['a3', 'a0', '下跌趋势确认腿 确认窗 3500/5/120s → 立即卖（v76 行为）'], ['a3', 'a2', '下跌趋势确认腿 确认窗 1500/3/60s → 立即卖'],
      ['a1', 'a0', '12 条普通窗腿 3500/5/120s → 1500/3/60s'], ['a4', 'a1', '再加 4 条特殊腿 → 1500/3/60s'], ['a6', 'a0', '拆因子·只把证据门 5→3（3500/3/120）'],
      ['a5', 'a0', '拆因子·纯时间 1.5s（1500/0/60）'], ['a7', 'a0', '下跌趋势确认腿 3500/5/120s → 纯时间 1.5s（1500/0/60）'], ['a7', 'a3', '下跌趋势确认腿 立即卖 → 纯时间 1.5s'], ['a5', 'a1', '纯时间 1.5s vs 1500/3/60（差在 3 笔 tick 证据门）'], ['rep', 'a0', '噪声底·a0 同代码重跑', 0], ['old', 'a0', '等价性·旧代码 d63d3a53 + v77 vs 新代码 + v77', 0]],
  },
  w1003: {
    title: '跨窗 w1003（10-03 00:00 ~ 10-05 00:00 全局 48h 窗，全部点位类型）',
    arms: {
      w0: { id: '64d3e526-cbeb-49a6-864f-2ab13d9f9228', label: 'v77 现状（普通窗 3500/5/120s）' },
      w1: { id: '5f67c58f-95c4-46bb-82a4-fff863666e55', label: '12 条普通窗腿 1500/3/60s' },
      w5: { id: '7993c1ea-8998-4c9e-850f-04a3d1c4ab09', label: '12 条普通窗腿 1500/0/60s（纯时间 1.5s）' },
      w4: { id: '9d0d435d-c0e2-427f-b4bd-b13609168abe', label: '15 条确认窗腿全 1500/3/60s（含止损/pump/famous/trim A）' },
      w3: { id: '01f81560-edb1-4a76-a42f-1c6a99bb67ff', label: '下跌趋势确认腿立即卖（v76 参照）' },
      w8: { id: '7bfab15e-7d94-48bc-b8ac-13be0761cfe3', label: '只有止损 -30 → 1500/3/60s' },
      w9: { id: '2a1629b5-a41d-4852-88db-b5ce1b071ca1', label: '下跌趋势确认腿立即卖 + 止损 -30 → 1500/3/60s' },
    },
    base: null,
    pairs: [['w1', 'w0', '12 条普通窗腿 3500/5/120s → 1500/3/60s'], ['w5', 'w0', '12 条普通窗腿 3500/5/120s → 纯时间 1.5s'], ['w5', 'w1', '纯时间 1.5s vs 1500/3/60（差在 3 笔 tick 证据门）'], ['w4', 'w1', '再加 4 条特殊腿（止损 -30/pump/famous 进场/trim A）→ 1500/3/60'], ['w4', 'w0', '15 条确认窗腿全 1500/3/60 vs v77 现状'], ['w3', 'w0', '下跌趋势确认腿 确认窗 3500/5/120s → 立即卖（v76 行为）·跨窗'], ['w8', 'w0', '只有止损 -30 → 1500/3/60'], ['w9', 'w0', '两条崩盘型腿（下跌趋势确认立即卖 + 止损 1500/3/60）vs v77 现状'], ['w9', 'w3', '在「下跌趋势确认立即卖」之上再加 止损 1500/3/60']],
  },
};

const argv = process.argv.slice(2);
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
const SET = SETS[argOf('--set') || 'coll'];
const ARMS = SET.arms;
const only = argOf('--arms');
const PAIRS = (argOf('--pairs') ? argOf('--pairs').split(';').map((p) => p.split(':')) : SET.pairs).filter((p) => p.length >= 2);
const use = Object.entries(ARMS).filter(([k]) => !only || only.split(',').includes(k));

const LEG_NAMES = {
  sell_0_0: '断流 90s', sell_1_0: '断流 55s', sell_2_1: '做市破位', sell_3_1: '下跌趋势确认', sell_4_2: '止损 -30', sell_5_3: 'P3 毕业 90%',
  sell_6_5: 'P5 pump 失衡', sell_7_7: 'P7 收益 100%', sell_8_8: 'P8 毕业 98%', sell_9_11: 'P11 -25 全清', sell_10_11: 'P11 -25 减 1 卡',
  sell_11_11: 'P11 -35 全清', sell_12_10: 'P10 市值拱形', sell_13_10: 'P10 高点停滞', sell_14_10: 'P10 -15 锁盈', sell_15_1: 'P1 时间止损',
  sell_16_1: 'P1 famous 进场撤离', sell_17_1: 'P1 高浮盈保护', sell_18_1: 'P1 trim A', sell_19_1: 'P1 trim B', force_sell: '回测收尾强平', graduationSell: '毕业全清',
};
const ORDINARY = new Set(['sell_5_3', 'sell_7_7', 'sell_8_8', 'sell_9_11', 'sell_10_11', 'sell_11_11', 'sell_12_10', 'sell_13_10', 'sell_14_10', 'sell_15_1', 'sell_3_1']);
const legName = (id) => LEG_NAMES[id] || id || '(无腿 id)';

/**
 * 全量拉取（keyset 分页）：PostgREST 默认 max-rows=1000 静默截断大 limit——w1003 臂成交 >1000 行，
 * 首版报告只统计到前 1000 行（416 买 + 584 卖「恰好 1000」）。按 id 升序 + 游标 .gt('id') 循环到取空。
 */
async function fetchAll(makeQuery, key = 'id') {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    let q = makeQuery().order(key, { ascending: true }).limit(1000);
    if (cursor) q = q.gt(key, cursor);
    const r = await q;
    if (r.error) throw new Error(r.error.message);
    const rows = r.data || [];
    out.push(...rows);
    if (rows.length < 1000) break;
    cursor = rows[rows.length - 1][key];
  }
  return out;
}

async function loadArm(db, id) {
  const tradeRows = await fetchAll(() => db.from('trades').select('id, token_address, trade_direction, input_amount, output_amount, created_at, success, signal_id').eq('experiment_id', id));
  const sigRows = await fetchAll(() => db.from('strategy_signals').select('id, action, executed, metadata').eq('experiment_id', id).eq('action', 'sell'));
  const trades = { data: tradeRows }; const sig = { data: sigRows };
  const sigLeg = new Map();
  const legs = {};
  for (const s of sig.data || []) {
    const m = s.metadata || {};
    const id2 = m.strategyId || '(无)';
    if (s.id) sigLeg.set(s.id, id2);
    const ex = s.executed === true || s.executed === 'true';
    const L = legs[id2] = legs[id2] || { rows: 0, ex: 0, ppSum: 0, ppN: 0, wait: [], over: 0, forced: 0, bnb: 0 };
    L.rows++;
    if (!ex) continue;
    L.ex++; const pp = Number(m.profitPercent); if (Number.isFinite(pp)) { L.ppSum += pp; L.ppN++; }
    const d = m.sellDebounce;
    if (d && d.mode === 'window') { const w = Number(d.waitMs); L.wait.push(w); if (w > Number(d.debounceMs)) L.over++; if (d.forced === true) L.forced++; }
  }
  const perTok = {}; let buyN = 0; let buyBnb = 0; let sellBnb = 0; let sellN = 0; let unlinked = 0;
  for (const t of trades.data || []) {
    if (t.success !== true && t.success !== 'true') continue;
    const tok = String(t.token_address || '').toLowerCase();
    const p = perTok[tok] = perTok[tok] || { buy: 0, sell: 0, buyN: 0, sellN: 0, firstBuy: null, lastSell: null };
    if (t.trade_direction === 'buy') { const amt = Number(t.input_amount); buyN++; buyBnb += amt; p.buy += amt; p.buyN++; if (!p.firstBuy || t.created_at < p.firstBuy) p.firstBuy = t.created_at; }
    else if (t.trade_direction === 'sell') {
      const amt = Number(t.output_amount); sellN++; sellBnb += amt; p.sell += amt; p.sellN++; if (!p.lastSell || t.created_at > p.lastSell) p.lastSell = t.created_at;
      const leg = t.signal_id ? sigLeg.get(t.signal_id) : null;
      if (leg && legs[leg]) legs[leg].bnb += amt; else unlinked++;
    }
  }
  for (const p of Object.values(perTok)) p.pnl = p.sell - p.buy;
  const toks = Object.entries(perTok).filter(([, p]) => p.buyN > 0);
  const pnl = sellBnb - buyBnb;
  const wins = toks.filter(([, p]) => p.pnl > 1e-9).length;
  return { id, buyN, buyBnb, sellBnb, sellN, pnl, roi: buyBnb > 0 ? (pnl / buyBnb) * 100 : 0, tokens: toks.length, wins, winRate: toks.length ? (wins / toks.length) * 100 : 0, perTok, legs, unlinked };
}

const f = (x, n = 4) => (Number.isFinite(x) ? x.toFixed(n) : '-');
const sgn = (x, n = 4) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) : '-');
const pct = (x) => (Number.isFinite(x) ? x.toFixed(2) + '%' : '-');
const med = (arr) => { if (!arr.length) return NaN; const a = [...arr].sort((x, y) => x - y); return a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2; };

(async () => {
  const { dbManager } = require('../src/services/dbManager');
  const db = dbManager.getClient();
  const R = {};
  for (const [k, a] of use) {
    const st = await db.from('experiments').select('status').eq('id', a.id).limit(1);
    if (st.error) console.log(`  (状态查询出错: ${st.error.message}——按未完成处理)`);
    const status = st.data && st.data[0] && st.data[0].status;
    if (status !== 'completed') { console.log(`⚠ 臂 ${k} (${String(a.id).slice(0, 8)}) status=${status || '未建'}——跳过`); continue; }
    R[k] = await loadArm(db, a.id);
  }
  let B = null;
  if (SET.base && !only) { const st = await db.from('experiments').select('status').eq('id', SET.base).limit(1); if (st.data && st.data[0] && st.data[0].status === 'completed') B = await loadArm(db, SET.base); }
  const cols = [...use.map(([k]) => k), ...(B ? ['base'] : [])];
  const Rk = (k) => (k === 'base' ? B : R[k]);

  console.log(`═══ 总览 · ${SET.title} ═══`);
  console.log('臂 | 说明 | 买入笔 | 票数 | 投入 BNB | PnL BNB | ROI | 胜率(票) | 卖出成交笔');
  const row = (tag, label, r) => console.log(`${tag.padEnd(5)} | ${label} | ${r.buyN} | ${r.tokens} | ${f(r.buyBnb, 2)} | ${sgn(r.pnl)} | ${pct(r.roi)} | ${r.wins}/${r.tokens}=${pct(r.winRate)} | ${r.sellN}${r.unlinked ? `（${r.unlinked} 笔未挂到腿）` : ''}`);
  for (const [k, a] of use) if (R[k]) row(k, a.label, R[k]);
  if (B) row('base', SET.baseLabel, B);

  console.log('\n═══ 按腿卖出：成交笔 / 卖出时浮盈均值 / 确认窗实际等待（均值·中位·超窗占比·到上限强制次数）═══');
  const ids = [...new Set(cols.map((k) => Object.keys(Rk(k).legs)).flat())];
  ids.sort((x, y) => (R.a0 ? (R.a0.legs[y]?.ex || 0) - (R.a0.legs[x]?.ex || 0) : (R.w0 ? (R.w0.legs[y]?.ex || 0) - (R.w0.legs[x]?.ex || 0) : 0)));
  console.log('腿 | ' + cols.join(' | '));
  for (const id of ids) {
    const cells = cols.map((k) => {
      const L = Rk(k).legs[id]; if (!L || !L.rows) return '—';
      const w = L.wait;
      return `${L.ex}笔/${L.ppN ? (L.ppSum / L.ppN).toFixed(1) : '-'}%${w.length ? `·等${(w.reduce((a, b) => a + b, 0) / w.length / 1000).toFixed(1)}s·中${(med(w) / 1000).toFixed(1)}s·超窗${Math.round((L.over / w.length) * 100)}%${L.forced ? `·强制${L.forced}` : ''}` : ''}`;
    });
    console.log(`${legName(id).padEnd(10)}${ORDINARY.has(id) ? '〔普通窗〕' : '　　　　'} | ${cells.join(' | ')}`);
  }

  console.log('\n═══ 按腿卖出所得 BNB（同一批买入相同 → 臂间 PnL 差 = 各腿卖出所得差；含强平腿）═══');
  console.log('腿 | ' + cols.join(' | ') + ' | 合计');
  for (const id of ids) {
    const cells = cols.map((k) => f(Rk(k).legs[id]?.bnb || 0, 3));
    if (cells.every((c) => c === '0.000')) continue;
    console.log(`${legName(id).padEnd(12)} | ${cells.join(' | ')} | ${f(cells.reduce((s, c) => s + Number(c), 0), 3)}`);
  }

  for (const [ka, kb, title, quiet] of PAIRS) {
    const A = Rk(ka); const Bm = Rk(kb); if (!A || !Bm) continue;
    const toks = new Set([...Object.keys(A.perTok), ...Object.keys(Bm.perTok)]);
    const toksT = [...toks];
    let better = 0; let worse = 0; let same = 0; let betterSum = 0; let worseSum = 0; const movers = [];
    for (const t of toks) {
      const pa = A.perTok[t] ? A.perTok[t].pnl : 0; const pb = Bm.perTok[t] ? Bm.perTok[t].pnl : 0;
      const d = pa - pb;
      if (Math.abs(d) < 1e-9) same++; else if (d > 0) { better++; betterSum += d; } else { worse++; worseSum += d; }
      if (Math.abs(d) >= 0.02) movers.push({ t, d, pa, pb });
    }
    console.log(`\n── ${title}：${ka} − ${kb} ──`);
    console.log(`   ROI ${pct(Bm.roi)} → ${pct(A.roi)}（Δ ${sgn(A.roi - Bm.roi, 2)}pt） | PnL ${sgn(Bm.pnl)} → ${sgn(A.pnl)}（Δ ${sgn(A.pnl - Bm.pnl)} B） | 胜率 ${Bm.wins}/${Bm.tokens} → ${A.wins}/${A.tokens}（Δ ${sgn(A.winRate - Bm.winRate, 1)}pt） | 票 ${Bm.tokens}→${A.tokens} | 买入 ${Bm.buyN}→${A.buyN}`);
    console.log(`   票级：变好 ${better}（${sgn(betterSum)}） / 变差 ${worse}（${sgn(worseSum)}） / 不变 ${same}`);
    const both = toksT.filter((t) => A.perTok[t] && Bm.perTok[t]); const onlyA = toksT.filter((t) => A.perTok[t] && !Bm.perTok[t]); const onlyB = toksT.filter((t) => !A.perTok[t] && Bm.perTok[t]);
    const sum = (arr, R) => arr.reduce((x, t) => x + R.perTok[t].pnl, 0);
    if (onlyA.length || onlyB.length) console.log(`   拆分：两臂都买入 ${both.length} 票 Σ ${sgn(sum(both, Bm))} → ${sgn(sum(both, A))}（Δ ${sgn(sum(both, A) - sum(both, Bm))}） | 仅 ${ka} 买入 ${onlyA.length} 票 Σ ${sgn(sum(onlyA, A))} | 仅 ${kb} 买入 ${onlyB.length} 票 Σ ${sgn(sum(onlyB, Bm))}`);
    else console.log(`   两臂买入票完全相同（${both.length} 票）——Δ 全部来自卖出侧`);
    if (quiet) continue;
    movers.sort((x, y) => y.d - x.d);
    for (const m of movers.slice(0, 5)) console.log(`     ${sgn(m.d, 3)}  ${m.t.slice(0, 10)}…（${f(m.pb, 3)} → ${f(m.pa, 3)}）`);
    if (movers.length > 10) console.log('     …');
    for (const m of movers.slice(-5).reverse()) console.log(`     ${sgn(m.d, 3)}  ${m.t.slice(0, 10)}…（${f(m.pb, 3)} → ${f(m.pa, 3)}）`);
  }
  process.exit(0);
})().catch((e) => { console.error('FATAL', (e && e.stack) || e); process.exit(1); });
