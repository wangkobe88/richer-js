#!/usr/bin/env node
/**
 * 做市币识别「还能早多少」瓶颈分析（只读；读 scan-early-famous.cjs 的五窗 JSONL，零 DB）。
 * 问题：现行普通做市币判据 12 个子句里哪一条让识别晚？把某一条放宽后，真做市票能提前多久/便宜多少，
 *       又会多带进来多少「现行判据 180 秒内始终不认」的假票？
 * 口径：
 *  - 真做市票 = 扫描记录里 regular 非空的票（现行判据在前 180 秒内首次成立）；regular.age / regular.price = 首次成立帧。
 *  - 帧快照只覆盖前 60 秒：首中在 60 秒之后的真做市票，其首中帧不在帧表里，只能做「放宽后是否在前 60 秒内提前成立」的计数。
 *  - 子句首真时刻 = 在首中帧之前该子句第一次为真的帧龄（空值比较恒 false，与 ConditionEvaluator 一致）。
 *  - 放宽某子句后的「提前量」= 首中龄 − 放宽后首个成立帧龄；「便宜多少」= 首中帧价 ÷ 放宽后成立帧价 − 1。
 *  - ⚠票集经过预筛（b2w≥39 ∧ act≥0.39 ∧ cur≤79 同帧成立过），假票计数只在该票集内有效——本分析只比较「各放宽方案之间」的相对量。
 *  第二部分（T319 续）：便宜区间有多短 + 等证据的代价——真做市票价格首次过 +60% / +80% 的票龄、
 *  价格还在 +60% 以内的最后一帧差哪些子句、首中涨幅、首过 +80% → 首中的间隔与期间涨幅。
 * 用法：node scripts/mm-early-study/analyze-recognition-lag.cjs <窗口=jsonl> [...]
 */
'use strict';
const fs = require('fs');
const files = process.argv.slice(2);
if (!files.length) { console.error('用法见文件头'); process.exit(1); }
const ge = (v, x) => v != null && Number.isFinite(v) && v >= x;
const le = (v, x) => v != null && Number.isFinite(v) && v <= x;

// 现行普通做市币判据的 12 个原子子句（与注册表逐条对应；改注册表须同步）
const CLAUSES = [
  ['age≥3',        (f) => ge(f[0], 3)],
  ['act≥2.5',      (f) => ge(f[2], 2.5)],
  ['tps≥1.5',      (f) => ge(f[3], 1.5)],
  ['gap16≥80',     (f) => ge(f[4], 80)],
  ['b2w≥60',       (f) => ge(f[5], 60)],
  ['fbSup<20',     (f) => le(f[6], 20)],
  ['lbc≤40',       (f) => le(f[7], 40)],
  ['curVs≥80',     (f) => ge(f[1], 80)],
  ['curVs≤200',    (f) => le(f[1], 200)],
  ['tbc≥8',        (f) => ge(f[8], 8)],
  ['tbc≤70',       (f) => le(f[8], 70)],
  ['span≥8',       (f) => ge(f[9], 8)],
];
const curOk = (f) => CLAUSES.every(([, fn]) => fn(f));

// 单子句放宽方案：名字 → 替换某子句的谓词
const VARIANTS = [
  ['curVs≥80 → ≥60',      7, (f) => ge(f[1], 60) && le(f[1], 200)],
  ['curVs≥80 → ≥45',      7, (f) => ge(f[1], 45) && le(f[1], 200)],
  ['curVs≥80 → ≥28.5',    7, (f) => ge(f[1], 28.5) && le(f[1], 200)],
  ['tbc≥8 → ≥5',          9, (f) => ge(f[8], 5) && le(f[8], 70)],
  ['tbc≥8 → ≥4',          9, (f) => ge(f[8], 4) && le(f[8], 70)],
  ['span≥8 → ≥5',        11, (f) => ge(f[9], 5)],
  ['span≥8 → ≥4',        11, (f) => ge(f[9], 4)],
  ['act≥2.5 → ≥1.4',      1, (f) => ge(f[2], 1.4)],
  ['tps≥1.5 → ≥1.1',      2, (f) => ge(f[3], 1.1)],
  ['gap16≥80 → ≥70',      3, (f) => ge(f[4], 70)],
  ['b2w≥60 → ≥49',        4, (f) => ge(f[5], 49)],
];
const med = (a) => { const x = a.filter((v) => v != null && Number.isFinite(v)).sort((p, q) => p - q); return x.length ? x[x.length >> 1] : null; };
const pct = (n, d) => d ? (100 * n / d).toFixed(0) + '%' : '—';

const tot = { tokens: 0, regular: 0, regularIn60: 0, regularAfter60: 0 };
// 第二部分（T319 续）汇总容器
const W = { fireAge: [], t60: [], t80: [], wait: [], rise: [], cvFire: [], lowN: 0, lowReady: 0, lowAge: [], lowMissing: {}, b2wFirst: [], tbc8First: [] };
const binding = {};       // 瓶颈子句 → 瓶颈票数
const leadBy = Object.fromEntries(CLAUSES.map(([n]) => [n, []]));
const varAgg = VARIANTS.map(() => ({ earlierIn60: 0, earlierAfter60: 0, sec: [], cheap: [], falsePos: 0 }));

for (const spec of files) {
  const [label, file] = spec.split('=');
  const toks = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const w = { tokens: toks.length, regular: 0, in60: 0, after60: 0, bind: {}, v: VARIANTS.map(() => ({ e60: 0, eAfter: 0, sec: [], cheap: [], fp: 0 })) };
  for (const t of toks) {
    const F = t.frames; if (!F || !F.length) continue;
    if (t.regular) {
      w.regular++;
      let fireIdx = -1;
      if (t.regular.age <= 60.5) { fireIdx = F.findIndex((f) => Math.abs(f[0] - t.regular.age) < 0.01 && curOk(f)); }
      if (fireIdx >= 0) {
        w.in60++;
        // ── 第二部分数据（T319 续）──
        W.fireAge.push(F[fireIdx][0]);
        const i60p = F.findIndex((f) => ge(f[1], 60)); if (i60p >= 0) W.t60.push(F[i60p][0]);
        const i80p = F.findIndex((f) => ge(f[1], 80)); if (i80p >= 0) { W.t80.push(F[i80p][0]); W.wait.push(F[fireIdx][0] - F[i80p][0]); const r = F[fireIdx][14] / F[i80p][14] - 1; if (Number.isFinite(r) && r > -5 && r < 20) W.rise.push(r); }
        W.cvFire.push(t.regular.cv);
        let lastLow = -1; for (let i = 0; i < F.length; i++) { if (le(F[i][1], 60)) lastLow = i; else if (lastLow >= 0) break; }
        if (lastLow >= 0) { const miss = CLAUSES.filter(([, fn]) => !fn(F[lastLow])); W.lowN++; W.lowAge.push(F[lastLow][0]); if (miss.length === 0) W.lowReady++; for (const [n] of miss) W.lowMissing[n] = (W.lowMissing[n] || 0) + 1; }
        const ib2 = F.findIndex((f) => ge(f[5], 60)); if (ib2 >= 0) W.b2wFirst.push(F[ib2][0]);
        const itb = F.findIndex((f) => ge(f[8], 8)); if (itb >= 0) W.tbc8First.push(F[itb][0]);
        // 子句首真时刻与「到首中帧为止最近一次变真」的时刻（非单调子句以最近一次为准）
        let worst = null, worstLead = Infinity;
        for (const [name, fn] of CLAUSES) {
          let lastTrue = -1, firstTrue = -1;
          for (let i = 0; i <= fireIdx; i++) if (fn(F[i])) { if (firstTrue < 0) firstTrue = i; lastTrue = i; }
          // 最近一次「由假变真」的帧：从 lastTrue 往前找到第一个为假的帧
          let since = 0;
          for (let i = lastTrue; i >= 0; i--) { if (!fn(F[i])) { since = i + 1; break; } }
          const lead = F[fireIdx][0] - F[since][0];
          leadBy[name].push(lead);
          if (lead < worstLead) { worstLead = lead; worst = name; }
        }
        if (worst) { w.bind[worst] = (w.bind[worst] || 0) + 1; binding[worst] = (binding[worst] || 0) + 1; }
      } else w.after60++;
    }
    // 放宽方案
    VARIANTS.forEach(([vn, idx, fn], k) => {
      const okV = (f) => CLAUSES.every(([n2, fn2], j) => (j === idx ? fn(f) : fn2(f)));
      const first = F.find(okV);
      if (!first) return;
      const v = w.v[k];
      if (t.regular) {
        if (t.regular.age <= 60.5) {
          // 首中帧在帧表内：放宽后是否严格更早
          const fireIdx = F.findIndex((f) => Math.abs(f[0] - t.regular.age) < 0.01 && curOk(f));
          if (fireIdx >= 0) {
            const gain = F[fireIdx][0] - first[0];
            if (gain > 0.5) { v.e60++; v.sec.push(gain); const c = F[fireIdx][14] / first[14] - 1; if (Number.isFinite(c) && c > 0 && c < 20) v.cheap.push(c); }
          }
        } else { v.eAfter++; v.sec.push(t.regular.age - first[0]); const c = t.regular.price / first[14] - 1; if (Number.isFinite(c) && c > 0 && c < 20) v.cheap.push(c); }
      } else v.fp++;
    });
  }
  tot.tokens += w.tokens; tot.regular += w.regular; tot.regularIn60 += w.in60; tot.regularAfter60 += w.after60;
  VARIANTS.forEach((_, k) => { const a = varAgg[k], v = w.v[k]; a.earlierIn60 += v.e60; a.earlierAfter60 += v.eAfter; a.sec.push(...v.sec); a.cheap.push(...v.cheap); a.falsePos += v.fp; });
  console.log(`\n[${label}] 预筛票 ${w.tokens} ｜ 真做市票（现行判据 180s 内首中）${w.regular}：首中 ≤60s ${w.in60} / >60s ${w.after60}`);
  console.log('  瓶颈子句（到首中那一刻才最后满足的那一条）：' + Object.entries(w.bind).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(' | '));
}

console.log(`\n${'='.repeat(100)}\n五窗合计：预筛票 ${tot.tokens}，真做市票 ${tot.regular}（首中 ≤60s ${tot.regularIn60}）`);
console.log('瓶颈子句分布：' + Object.entries(binding).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}: ${n}（${pct(n, tot.regularIn60)}）`).join(' | '));
console.log('各子句「提前满足的余量」中位秒数（越大=这条越不是瓶颈）：');
for (const [name] of CLAUSES) { const x = leadBy[name]; const q = (p) => x.sort((a, b) => a - b)[Math.floor(x.length * p)]; console.log(`  ${name.padEnd(12)} 中位 ${q(0.5).toFixed(1)}s ｜ 25 分位 ${q(0.25).toFixed(1)}s`); }
console.log('\n单子句放宽方案（真做市票里能提前认出多少 / 提前多久 / 便宜多少 / 多带进来多少假票）：');
console.log('  方案 | 提前认出（首中≤60s 的 N 票里）| 提前量中位 | 入场价低（中位）| 首中>60s 的票里提前到 60s 内 | 新增假票（现行判据 180s 内不认）');
VARIANTS.forEach(([vn], k) => { const a = varAgg[k]; console.log(`  ${vn.padEnd(20)} | ${String(a.earlierIn60).padStart(3)} / ${tot.regularIn60}（${pct(a.earlierIn60, tot.regularIn60)}）| ${a.sec.length ? med(a.sec).toFixed(1) + 's' : '—'} | ${a.cheap.length ? (100 * med(a.cheap)).toFixed(0) + '%' : '—'} | ${a.earlierAfter60} / ${tot.regularAfter60} | ${a.falsePos}`); });

// ── 第二部分（T319 续）：便宜区间有多短、等证据的代价 ──
const qq = (a, p) => { const x = a.filter((v) => v != null && Number.isFinite(v)).sort((u, v) => u - v); return x.length ? x[Math.min(x.length - 1, Math.floor(x.length * p))] : null; };
const f1 = (v) => v == null ? '—' : Number(v).toFixed(1);
console.log(`\n${'='.repeat(100)}\n便宜区间与等证据的代价（真做市票，五窗）`);
console.log(`价格首次涨到 +60% 的票龄：中位 ${f1(med(W.t60))}s（25/75 分位 ${f1(qq(W.t60, .25))} / ${f1(qq(W.t60, .75))}s；可定位 ${W.t60.length} 张）｜ 首次涨到 +80%：中位 ${f1(med(W.t80))}s（${f1(qq(W.t80, .25))} / ${f1(qq(W.t80, .75))}s）`);
console.log(`「同块≥2 钱包买入占比 ≥60%」首次成立票龄中位 ${f1(med(W.b2wFirst))}s ｜ 「有交易块 ≥8」首次成立中位 ${f1(med(W.tbc8First))}s`);
console.log(`现行判据首中票龄：中位 ${f1(med(W.fireAge))}s（${f1(qq(W.fireAge, .25))} / ${f1(qq(W.fireAge, .75))}s）｜ 首中那一刻较发行价涨幅：中位 +${med(W.cvFire)}%（${qq(W.cvFire, .25)} / ${qq(W.cvFire, .75)}）`);
console.log(`首过 +80% → 判据首中：间隔中位 ${f1(med(W.wait))}s（${f1(qq(W.wait, .25))} / ${f1(qq(W.wait, .75))}s）｜ 期间价格又涨：中位 +${(100 * med(W.rise)).toFixed(0)}%`);
const bk = { '≤0': 0, '0~10%': 0, '10~25%': 0, '25~50%': 0, '>50%': 0 };
for (const r of W.rise) bk[r <= 0 ? '≤0' : r < 0.10 ? '0~10%' : r < 0.25 ? '10~25%' : r < 0.50 ? '25~50%' : '>50%']++;
console.log('期间涨幅分布：' + Object.entries(bk).map(([k, n]) => `${k}: ${n}（${pct(n, W.rise.length)}）`).join('，'));
console.log(`价格还在 +60% 以内的最后一个评估帧（${W.lowN} 张，票龄中位 ${f1(med(W.lowAge))}s）：12 条全部成立的票 ${W.lowReady}（${pct(W.lowReady, W.lowN)}）`);
console.log('那一刻还不成立的子句：' + Object.entries(W.lowMissing).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}: ${n}（${pct(n, W.lowN)}）`).join(' | '));
