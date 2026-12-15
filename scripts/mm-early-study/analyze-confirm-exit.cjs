#!/usr/bin/env node
/**
 * 做市币「早买 + N 秒内严格判据不成立就离场」只读分析（T319 续二；读 scan-early-famous.cjs 的五窗 JSONL，零 DB）。
 * 问题：现行普通做市币判据 12 子句里，「谁在买」的指纹子句不动、只放宽「证据累积」子句（有交易块 / 块跨度 / 近 10 秒成交额），
 *       真做市票能早买多少、结局差多少？新放进来的票结局如何？加上「N 秒内现行判据不成立就离场」后净值如何？
 * 口径（读数前必看）：
 *  - 放宽帧 = 放宽判据在前 60 秒内首个成立的块末评估帧（≈ 引擎触发帧）；入场价 = 该帧价。
 *  - 真做市票 = 现行判据前 180 秒内首中（扫描记录 regular 非空）；「买点提前」= 现行首中帧比放宽帧晚 >0.5 秒。
 *    与现行同一帧买的真票两种规则结果相同，不计入。
 *  - 新放进来的票 = 现行判据 180 秒内始终不成立、放宽判据前 60 秒内成立的票。
 *  - 确认 = 现行判据在放宽帧之后 N 秒内成立（沿用现行首中帧时刻）；确认 → 持有，结局从放宽帧价粗估；
 *    未确认 → 在放宽帧之后 N 秒的第一笔 tick 价离场（无后续成交按 0）。
 *  - 粗估结局 = TP30/SL25 首次触及（同 analyze-early-famous.cjs；不建模引擎卖腿 / 确认窗 / 在场门 / 因子门 / 自身冲击）——
 *    ★只定方向、不作落刀依据，落地与否以引擎 A/B 为准。
 *  - 净差（点）= 该方案下入场票的粗估合计 − 这些票里「真做市票」按现行规则买的粗估合计（新放进来的票现行不买 = 0）；1 点 = 1 张票 1%。
 *  - ⚠票集经过预筛（b2w≥39 ∧ act≥0.39 ∧ cur≤79 同帧成立过），新放进来的票数只在该票集内有效。
 * 用法：node scripts/mm-early-study/analyze-confirm-exit.cjs <窗口=jsonl> [...]    环境变量 NS=2,3,4,5,8,12（B 部分的 N 档）
 */
'use strict';
const fs = require('fs');
const files = process.argv.slice(2);
if (!files.length) { console.error('用法见文件头'); process.exit(1); }
const NS = (process.env.NS || '2,3,4,5,8,12').split(',').map(Number);

const ge = (v, x) => v != null && Number.isFinite(v) && v >= x;
const le = (v, x) => v != null && Number.isFinite(v) && v <= x;
// 现行普通做市币判据 12 子句（与注册表逐条对应；改注册表须同步）
const BASE = { age: 3, act: 2.5, tps: 1.5, gap: 80, b2w: 60, fbSup: 20, lbc: 40, curLo: 80, curHi: 200, tbcLo: 8, tbcHi: 70, span: 8 };
const ok = (f, L) => ge(f[0], L.age) && ge(f[2], L.act) && ge(f[3], L.tps) && ge(f[4], L.gap) && ge(f[5], L.b2w) && le(f[6], L.fbSup) && le(f[7], L.lbc) && ge(f[1], L.curLo) && le(f[1], L.curHi) && ge(f[8], L.tbcLo) && le(f[8], L.tbcHi) && ge(f[9], L.span);
const merge = (ov) => Object.assign({}, BASE, ov);
// 基准方案：只放宽三条「证据累积」子句（有交易块 8→5 / 块跨度 8→5 / 近 10 秒成交额 2.5→1.4），指纹与价格窗不动
const SCHEME = { tbcLo: 5, span: 5, act: 1.4 };

const RELAX = [
  ['只放 act 2.5→1.4', { act: 1.4 }],
  ['只放 span 8→5', { span: 5 }],
  ['只放 tbc 8→5', { tbcLo: 5 }],
  ['tbc5·span5（act 不动）', { tbcLo: 5, span: 5 }],
  ['tbc5·span5·act2.0', { tbcLo: 5, span: 5, act: 2.0 }],
  ['tbc5·span5·act1.4（基准）', SCHEME],
  ['tbc5·span5·act1.4 + 价格下界 60', Object.assign({}, SCHEME, { curLo: 60 })],
  ['tbc5·span5·act1.4 + gap 70', Object.assign({}, SCHEME, { gap: 70 })],
  ['gap 80→70', { gap: 70 }],
  ['span5 + gap70', { span: 5, gap: 70 }],
  ['tbc4·span4·act1.4 + 价格 60 + gap 70', { tbcLo: 4, span: 4, act: 1.4, curLo: 60, gap: 70 }],
];
const SENS = [
  ['只放 act 1.4', { act: 1.4 }],
  ['只放 span 5', { span: 5 }],
  ['tbc5·span5（act 不动）', { tbcLo: 5, span: 5 }],
  ['tbc5·span5·act2.0', { tbcLo: 5, span: 5, act: 2.0 }],
  ['tbc5·span5·act1.4（基准）', SCHEME],
  ['tbc5·span5·act1.0', { tbcLo: 5, span: 5, act: 1.0 }],
  ['tbc6·span6·act1.4', { tbcLo: 6, span: 6, act: 1.4 }],
  ['tbc6·span5·act1.4', { tbcLo: 6, span: 5, act: 1.4 }],
  ['tbc5·span6·act1.4', { tbcLo: 5, span: 6, act: 1.4 }],
  ['tbc4·span4·act1.4', { tbcLo: 4, span: 4, act: 1.4 }],
  ['tbc4·span4·act1.0', { tbcLo: 4, span: 4, act: 1.0 }],
];

function firstIdxAfter(T, tRel) { let lo = 0, hi = T.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (T[mid] <= tRel) lo = mid + 1; else hi = mid; } return lo; }
function crudeR1(px, tRel, P0) {
  const [T, P] = px; if (!(P0 > 0)) return 0; let res = 0;
  for (let i = firstIdxAfter(T, tRel); i < T.length; i++) { const dt = T[i] - tRel; if (dt > 1800) break; const r = P[i] / P0 - 1; if (r <= -0.25) { res = -0.25; break; } if (r >= 0.30) { res = 0.30; break; } res = r; }
  return res * 100;
}
function exitAt(px, tRel, P0) { const [T, P] = px; if (!(P0 > 0)) return 0; const i = firstIdxAfter(T, tRel); if (i >= T.length) return 0; return (P[i] / P0 - 1) * 100; }
function fwd(px, tRel, P0) {          // 换口径用：+60s / +300s 末价涨幅、300 秒内最高价涨幅
  const [T, P] = px; const o = { ret60: null, ret300: null, max300: null };
  if (!(P0 > 0)) return o;
  for (let i = firstIdxAfter(T, tRel); i < T.length; i++) { const dt = T[i] - tRel; if (dt > 300) break; const r = (P[i] / P0 - 1) * 100; if (dt <= 60) o.ret60 = r; o.ret300 = r; if (o.max300 == null || r > o.max300) o.max300 = r; }
  return o;
}
const num = (a) => a.filter((v) => v != null && Number.isFinite(v));
const mean = (a) => { const x = num(a); return x.length ? x.reduce((s, v) => s + v, 0) / x.length : null; };
const med = (a) => { const x = num(a).slice().sort((p, q) => p - q); return x.length ? x[x.length >> 1] : null; };
const sum = (a) => a.reduce((s, v) => s + v, 0);
const win = (a) => { const x = num(a); return x.length ? (100 * x.filter((v) => v > 0).length / x.length).toFixed(0) + '%' : '—'; };
const f0 = (v) => v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(0);
const f1 = (v) => v == null ? '—' : (v >= 0 ? '+' : '') + v.toFixed(1);
const pct = (n, d) => d ? (100 * n / d).toFixed(0) + '%' : '—';
const line = (n = 100) => '='.repeat(n);

// ── 装载 + 每票的现行首中帧 ──
const toks = [];
for (const spec of files) {
  const [label, file] = spec.split('=');
  for (const l of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) { const t = JSON.parse(l); t.w = label; toks.push(t); }
}
const baseIdx = new Map();   // token → 现行判据在前 60 秒帧表内的首个成立帧下标（无 = -1）
let nTrue = 0, nTrue60 = 0;
for (const t of toks) {
  const F = t.frames; if (!F || !F.length) continue;
  const i = F.findIndex((f) => ok(f, BASE)); baseIdx.set(t, i);
  if (t.regular) { nTrue++; if (t.regular.age <= 60.5) nTrue60++; }
}
const WINS = [...new Set(toks.filter((t) => t.frames && t.frames.length).map((t) => t.w))];

/** 某放宽方案 + N 秒不确认即走：返回入场票逐票结果。kind：confirmed=确认后持有｜trueExited=真做市票未确认被离场｜newExited=新放进来的票被离场 */
function evalScheme(ov, N, exitDelaySec = 0) {
  const rows = [];
  const L = merge(ov);
  for (const t of toks) {
    const F = t.frames; if (!F || !F.length) continue;
    const fireIdx = baseIdx.get(t);
    const first = F.findIndex((f) => ok(f, L)); if (first < 0) continue;
    const isTrue = !!t.regular;
    const earlier = isTrue && fireIdx >= 0 && (F[fireIdx][0] - F[first][0] > 0.5);
    if (isTrue && !earlier) continue;                       // 与现行同一帧买：两种规则相同，不计
    const te0 = (F[first][22] - t.b) / 1000, P0 = F[first][14];
    const tFire = isTrue && fireIdx >= 0 ? (F[fireIdx][22] - t.b) / 1000 : null;
    const confirmed = tFire != null && tFire - te0 <= N + 1e-9;
    const r = confirmed ? crudeR1(t.px, te0, P0) : exitAt(t.px, te0 + N + exitDelaySec, P0);
    const cur = isTrue && fireIdx >= 0 ? crudeR1(t.px, tFire, F[fireIdx][14]) : 0;
    rows.push({ w: t.w, kind: confirmed ? 'confirmed' : (isTrue ? 'trueExited' : 'newExited'), r, cur, d: r - cur, lead: tFire != null ? tFire - te0 : null, cv0: F[first][1] });
  }
  return rows;
}
const netByWin = (rows) => { const o = {}; for (const r of rows) o[r.w] = (o[r.w] || 0) + r.d; return WINS.map((w) => `${w} ${f0(o[w] || 0)}`).join('，'); };

console.log(`${line()}\n样本：预筛票 ${toks.filter((t) => t.frames && t.frames.length).length}，真做市票（现行判据 180s 内首中）${nTrue}（首中 ≤60s ${nTrue60}）｜ 窗口：${WINS.join('，')}`);

// ── A. 保留指纹、放宽累积子句：不带离场 ──
console.log(`\n${line()}\nA. 只放宽、不离场：真做市票能早买多少 / 新放进来的票结局（粗估 TP30/SL25）`);
console.log('方案 | 真票买点提前 | 提前中位 | 便宜中位 | 同一批真票粗估：提前买 vs 现行买（变好/变差）| 新放进来的票 n | 新票粗估均值（胜率）| 新票逐窗 n（均值）');
for (const [vn, ov] of RELAX) {
  const L = merge(ov);
  const sec = [], cheap = [], eR = [], cR = [], fp = []; let better = 0, worse = 0, after = 0;
  for (const t of toks) {
    const F = t.frames; if (!F || !F.length) continue;
    const first = F.findIndex((f) => ok(f, L)); if (first < 0) continue;
    const fireIdx = baseIdx.get(t);
    if (t.regular) {
      if (fireIdx >= 0) {
        const gain = F[fireIdx][0] - F[first][0];
        if (gain > 0.5) {
          sec.push(gain); const c = F[fireIdx][14] / F[first][14] - 1; if (Number.isFinite(c) && c > 0 && c < 20) cheap.push(c);
          const a = crudeR1(t.px, (F[first][22] - t.b) / 1000, F[first][14]), b = crudeR1(t.px, (F[fireIdx][22] - t.b) / 1000, F[fireIdx][14]);
          eR.push(a); cR.push(b); if (a > b + 1e-9) better++; else if (a < b - 1e-9) worse++;
        }
      } else after++;
    } else fp.push({ w: t.w, r: crudeR1(t.px, (F[first][22] - t.b) / 1000, F[first][14]) });
  }
  const fw = {}; for (const x of fp) (fw[x.w] || (fw[x.w] = [])).push(x.r);
  console.log(`${vn} | ${sec.length}${after ? '（另有 ' + after + ' 张首中 >60s）' : ''} | ${sec.length ? med(sec).toFixed(1) + 's' : '—'} | ${cheap.length ? (100 * med(cheap)).toFixed(0) + '%' : '—'} | ${f0(mean(eR))}% vs ${f0(mean(cR))}%（${better}/${worse}，n=${eR.length}）| ${fp.length} | ${f0(mean(fp.map((x) => x.r)))}%（${win(fp.map((x) => x.r))}）| ${WINS.map((w) => `${w} ${(fw[w] || []).length}（${f0(mean(fw[w] || []))}%）`).join('，')}`);
}

// ── B. 基准方案 + N 秒不确认即走 ──
console.log(`\n${line()}\nB. 基准方案（${Object.entries(SCHEME).map(([k, v]) => `${k}=${v}`).join('·')}，其余同现行）+ N 秒内现行判据不成立就离场`);
for (const N of NS) {
  const rows = evalScheme(SCHEME, N);
  const g = (k) => rows.filter((r) => r.kind === k);
  const c = g('confirmed'), te = g('trueExited'), ne = g('newExited');
  console.log(`N=${String(N).padStart(2)}s：入场 ${rows.length} = 确认持有 ${c.length}（粗估 ${f0(mean(c.map((r) => r.r)))}%）+ 真票未确认走 ${te.length}（离场 ${f0(mean(te.map((r) => r.r)))}%）+ 新票走 ${ne.length}（离场 ${f0(mean(ne.map((r) => r.r)))}%）→ 净差 ${f0(sum(rows.map((r) => r.d)))} 点 ｜ 逐窗 ${netByWin(rows)}`);
}

// ── C. 敏感性：线值邻域 × N ──
console.log(`\n${line()}\nC. 敏感性：线值邻域 × N（净差点｜逐窗）`);
for (const [vn, ov] of SENS) {
  console.log(`[${vn}]`);
  for (const N of [2, 3, 4, 5]) { const rows = evalScheme(ov, N); console.log(`  N=${N}s：入场 ${rows.length}，确认 ${rows.filter((r) => r.kind === 'confirmed').length}，净差 ${f0(sum(rows.map((r) => r.d)))} 点 ｜ ${netByWin(rows)}`); }
}

// ── D. 稳健性：结局换口径 / 离场延迟 ──
console.log(`\n${line()}\nD. 稳健性（基准方案 N=3s）`);
{
  const L = merge(SCHEME); const N = 3;
  const confA = [], confB = [], newRaw = [];
  for (const t of toks) {
    const F = t.frames; if (!F || !F.length) continue;
    const fireIdx = baseIdx.get(t);
    const first = F.findIndex((f) => ok(f, L)); if (first < 0) continue;
    const isTrue = !!t.regular, earlier = isTrue && fireIdx >= 0 && (F[fireIdx][0] - F[first][0] > 0.5);
    if (isTrue && !earlier) continue;
    const te0 = (F[first][22] - t.b) / 1000, P0 = F[first][14];
    const tFire = isTrue && fireIdx >= 0 ? (F[fireIdx][22] - t.b) / 1000 : null;
    if (tFire != null && tFire - te0 <= N + 1e-9) { confA.push(fwd(t.px, te0, P0)); confB.push(fwd(t.px, tFire, F[fireIdx][14])); }
    else if (!isTrue) newRaw.push({ px: t.px, te0, P0 });
  }
  console.log(`确认持有的 ${confA.length} 张：从放宽帧价起算 vs 同一批票按现行规则（现行首中帧价）起算`);
  for (const k of ['ret60', 'ret300', 'max300']) {
    const a = confA.map((o) => o[k]), b = confB.map((o) => o[k]);
    console.log(`  ${k.padEnd(7)} 均值 ${f1(mean(a))}% vs ${f1(mean(b))}% ｜ 中位 ${f1(med(a))}% vs ${f1(med(b))}% ｜ >0 占比 ${win(a)} vs ${win(b)}`);
  }
  console.log(`新放进来的票（${newRaw.length} 张）3 秒离场损益分布：` + ((b) => Object.entries(b).map(([k, n]) => `${k}: ${n}`).join('，'))((() => { const b = { '≤-15': 0, '-15~-8': 0, '-8~0': 0, '>0': 0 }; for (const x of newRaw) { const r = exitAt(x.px, x.te0 + N, x.P0); b[r <= -15 ? '≤-15' : r <= -8 ? '-15~-8' : r < 0 ? '-8~0' : '>0']++; } return b; })()));
  for (const d of [0, 0.5, 1, 2]) { const rs = newRaw.map((x) => exitAt(x.px, x.te0 + N + d, x.P0)); console.log(`  离场延迟 +${d}s：新票离场均值 ${f1(mean(rs))}%（≤-15% 占比 ${pct(rs.filter((v) => v <= -15).length, rs.length)}）`); }
}

// ── E. 逐票净差分布 ──
console.log(`\n${line()}\nE. 逐票净差分布（基准方案 N=3s）`);
{
  const rows = evalScheme(SCHEME, 3);
  for (const k of ['confirmed', 'trueExited', 'newExited']) { const x = rows.filter((r) => r.kind === k); console.log(`  ${k.padEnd(11)} n=${String(x.length).padStart(3)} ｜ 方案均值 ${f0(mean(x.map((r) => r.r)))}% ｜ 现行均值 ${f0(mean(x.map((r) => r.cur)))}% ｜ 净差合计 ${f0(sum(x.map((r) => r.d)))} 点`); }
  const D = rows.map((r) => r.d).sort((a, b) => b - a); const tot = sum(D);
  console.log(`逐票净差：合计 ${f0(tot)} 点 ｜ >0 ${D.filter((v) => v > 0).length} 张 / <0 ${D.filter((v) => v < 0).length} 张 / =0 ${D.filter((v) => v === 0).length} 张 ｜ 中位 ${f0(D[D.length >> 1])} 点`);
  console.log('去掉净差最大的 k 张后合计：' + [1, 3, 5, 10, 20].map((k) => `k=${k} ${f0(tot - sum(D.slice(0, k)))}`).join(' ｜ '));
  const byW = {}; for (const r of rows) (byW[r.w] || (byW[r.w] = [])).push(r.d);
  console.log('逐窗：' + WINS.map((w) => `${w} n=${(byW[w] || []).length} 合计 ${f0(sum(byW[w] || []))}（>0 ${(byW[w] || []).filter((v) => v > 0).length} / <0 ${(byW[w] || []).filter((v) => v < 0).length}；去掉最大 1 张 ${f0(sum(byW[w] || []) - Math.max(...(byW[w] || [0])))}）`).join(' ｜ '));
  const c = rows.filter((r) => r.kind === 'confirmed');
  const bucket = (arr, key, name) => { const o = {}; for (const r of arr) (o[key(r)] || (o[key(r)] = [])).push(r.d); console.log(`确认持有的票按${name}：` + Object.entries(o).map(([k, a]) => `${k} n=${a.length} 净差 ${f0(sum(a))}`).join(' ｜ ')); };
  bucket(c, (r) => (r.lead <= 1 ? '≤1s' : r.lead <= 2 ? '2s' : '3s'), '提前量');
  bucket(c, (r) => (r.cv0 < 100 ? '+80~100%' : r.cv0 < 150 ? '+100~150%' : '+150%以上'), '放宽帧涨幅');
}
