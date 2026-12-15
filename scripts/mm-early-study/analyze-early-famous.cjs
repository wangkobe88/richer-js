#!/usr/bin/env node
/**
 * 早期做市形态 × famous 入场 扫描结果分析（T318 初值标定；读 scan-early-famous.cjs 的 JSONL，零 DB）。
 * 用法：node scripts/mm-early-study/analyze-early-famous.cjs <window=jsonl> [...]
 *   环境变量：PRICE_MODE=ath|cur（价格口径）  XS=28.5,45,60,79（价格上限档）  SHAPES=L1,L0,none
 *
 * 口径说明（读数前必看）：
 *  - 命中 = 该票前 60 秒内**第一个**满足「形态 ∧ 价格条件 ∧ famous 条件」的块末评估帧（≈ 引擎 maxTriggers=1 的触发帧）。
 *  - 价格口径 ath：发行以来最高价 ≤ X（athVsLaunchPct，单调——过线永久排除 =「还没拉起来过」）；
 *          cur：当前价 ≤ X（currentVsLaunchPct——暴涨后跌回途中会重新成立 = 接暴跌；只作对照）。
 *  - 结局从命中帧价格 P0 往后看（只用于评估，不参与判据）：maxN=N 秒内最高价涨幅、retN=N 秒末价涨幅。
 *  - crude 止盈止损 = 之后逐 tick 首次触及 ±线的收益（粗估：不建模引擎卖腿 / 确认窗 / 在场门，只用于候选间相对排序）。
 *  - 「现行臂」= 现行普通做市币判据首中帧：regAfter=其首中晚于命中帧的票数，价差=其入场价较命中帧价格。
 */
'use strict';
const fs = require('fs');

const files = process.argv.slice(2);
if (!files.length) { console.error('用法见文件头'); process.exit(1); }
const PRICE_MODE = process.env.PRICE_MODE || 'ath';
const XS = (process.env.XS || '28.5,45,60,79').split(',').map(Number);
const SHAPE_NAMES = (process.env.SHAPES || 'L1,L0,none').split(',');

const ge = (v, x) => v != null && Number.isFinite(v) && v >= x;
const le = (v, x) => v != null && Number.isFinite(v) && v <= x;
/** 形态候选（全部显式判 null：空值比较恒 false，与 ConditionEvaluator 一致） */
const SHAPES = {
  none: () => true,
  L0: (f) => ge(f[0], 3) && ge(f[5], 49) && ge(f[2], 0.79) && ge(f[8], 3),
  L1: (f) => ge(f[0], 3) && ge(f[2], 0.79) && ge(f[3], 0.9) && ge(f[4], 60) && ge(f[5], 49) && le(f[6], 24) && le(f[7], 49) && ge(f[8], 3) && ge(f[9], 3),
};
// 价格口径 ath：发行以来最高价 ≤ X——用逐帧 currentVsLaunchPct 的累计最大值还原（= athVsFloorPct 的块末粒度近似；
//   同一个地板锚；扫描记录的 athVsLaunchPct 分母是首笔可靠价、不同基，不能用）。单调：过线永久排除 =「还没拉起来过」。
//   cur：当前价 ≤ X（暴涨后跌回途中会重新成立 = 接暴跌；只作对照）。
function runningMaxCurVs(frames) { const out = new Array(frames.length); let m = -Infinity; for (let i = 0; i < frames.length; i++) { const v = frames[i][1]; if (v != null && Number.isFinite(v) && v > m) m = v; out[i] = m; } return out; }
const priceOkAt = (frames, runMax, i, X) => (PRICE_MODE === 'ath' ? le(runMax[i], X) : le(frames[i][1], X));

function outcome(px, tRel, P0) {
  const [T, P] = px;
  let lo = 0, hi = T.length;            // first index with T > tRel
  while (lo < hi) { const mid = (lo + hi) >> 1; if (T[mid] <= tRel) lo = mid + 1; else hi = mid; }
  const o = { max60: null, max300: null, ret60: null, ret300: null, crude: {} };
  if (!(P0 > 0)) return o;
  for (let i = lo; i < T.length; i++) {
    const dt = T[i] - tRel; if (dt > 1800) break;
    const r = P[i] / P0 - 1;
    if (dt <= 60) { if (o.max60 == null || r > o.max60) o.max60 = r; o.ret60 = r; }
    if (dt <= 300) { if (o.max300 == null || r > o.max300) o.max300 = r; o.ret300 = r; }
  }
  for (const [name, tp, sl, tmax] of [['R1', 0.30, -0.25, 1800], ['R2', 0.50, -0.20, 1800], ['R3', 0.30, -0.25, 300]]) {
    let res = 0;                        // 无后续成交 = 卖不出去按 0 计（粗估）
    for (let i = lo; i < T.length; i++) {
      const dt = T[i] - tRel; if (dt > tmax) break;
      const r = P[i] / P0 - 1;
      if (r <= sl) { res = sl; break; }
      if (r >= tp) { res = tp; break; }
      res = r;
    }
    o.crude[name] = res * 100;
  }
  return o;
}
const med = (arr) => { const a = arr.filter((v) => v != null && Number.isFinite(v)).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : null; };
const mean = (arr) => { const a = arr.filter((v) => v != null && Number.isFinite(v)); return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null; };
const pct = (n, d) => d ? (100 * n / d).toFixed(0) + '%' : '—';
const f1 = (v) => v == null ? '—' : v.toFixed(1);
const sgn = (v, d = 0) => v == null ? '—' : (v >= 0 ? '+' : '') + (100 * v).toFixed(d);

function analyze(label, toks) {
  console.log(`\n${'='.repeat(118)}\n窗口 ${label}：过预筛票 ${toks.length} | 价格口径=${PRICE_MODE === 'ath' ? '发行以来最高价 ≤ X' : '当前价 ≤ X'}`);
  const famEver = toks.filter((t) => t.frames.some((f) => ge(f[10], 1))).length;
  console.log(`  60 秒内 famous 进场过的票 ${famEver}（${pct(famEver, toks.length)}）| 现行普通做市判据首中票 ${toks.filter((t) => t.regular).length}`);
  for (const X of XS) {
    const famLow = toks.filter((t) => { const rm = runningMaxCurVs(t.frames); return t.frames.some((f, i) => ge(f[10], 1) && priceOkAt(t.frames, rm, i, X)); }).length;
    const shapeL1 = toks.filter((t) => { const rm = runningMaxCurVs(t.frames); return t.frames.some((f, i) => SHAPES.L1(f) && priceOkAt(t.frames, rm, i, X)); }).length;
    console.log(`  ${PRICE_MODE === 'ath' ? '最高价从未超过' : '价格 ≤'} +${X}%：famous 已进场 ${famLow} 票 | 松形态 L1 成立 ${shapeL1} 票`);
  }
  for (const sName of SHAPE_NAMES) {
    const S = SHAPES[sName];
    for (const X of XS) {
      for (const famMode of ['fam>=1', 'fam=0']) {
        const hits = [];
        for (const t of toks) {
          const rm = runningMaxCurVs(t.frames);
          let f = null;
          for (let i = 0; i < t.frames.length; i++) { const fr = t.frames[i]; if (S(fr) && priceOkAt(t.frames, rm, i, X) && (famMode === 'fam>=1' ? ge(fr[10], 1) : fr[10] === 0)) { f = fr; break; } }
          if (!f) continue;
          hits.push({ t, f, o: outcome(t.px, (f[22] - t.b) / 1000, f[14]) });
        }
        const n = hits.length;
        const regAfter = hits.filter((h) => h.t.regular && h.t.regular.age > h.f[0] + 0.5);
        console.log(`  [${sName.padEnd(4)} X≤${String(X).padEnd(4)} ${famMode}] n=${String(n).padStart(4)} 龄中位 ${f1(med(hits.map((h) => h.f[0])))}s 涨幅中位 +${f1(med(hits.map((h) => h.f[1])))}% 涨幅均 +${f1(mean(hits.map((h) => h.f[1])))}%`
          + ` | 现行臂之后才首中 ${regAfter.length} 票(价差中位 ${sgn(med(regAfter.map((h) => h.t.regular.price / h.f[14] - 1)))}%)`
          + ` | 5分钟最高:中位 ${sgn(med(hits.map((h) => h.o.max300)))}% 均 ${sgn(mean(hits.map((h) => h.o.max300)))}% ≥30%:${pct(hits.filter((h) => h.o.max300 != null && h.o.max300 >= 0.30).length, n)} ≥100%:${pct(hits.filter((h) => h.o.max300 != null && h.o.max300 >= 1).length, n)}`
          + ` | 5分钟末:均 ${sgn(mean(hits.map((h) => h.o.ret300 == null ? 0 : h.o.ret300)), 1)}% 胜率 ${pct(hits.filter((h) => h.o.ret300 != null && h.o.ret300 > 0).length, n)}`
          + ` | 粗估 TP30/SL25 ${f1(mean(hits.map((h) => h.o.crude.R1)))}% TP50/SL20 ${f1(mean(hits.map((h) => h.o.crude.R2)))}% | 无后续成交 ${hits.filter((h) => h.o.max300 == null).length}`);
      }
    }
  }
}

for (const spec of files) {
  const [label, file] = spec.split('=');
  const toks = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  analyze(label, toks);
}
