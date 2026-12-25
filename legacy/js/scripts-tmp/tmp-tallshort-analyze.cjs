#!/usr/bin/env node
/**
 * 「高而短的上涨腿」诊断·本地复算（零 DB）
 *   用户（2026-12-02）：看 w1102 实验 a47a80a9 票 Moonbix 0xdf4059…7777（steady_trend_climb）——「感觉点位不好，上涨腿，高而且短。
 *   能不能把高而短的情况找出来，看看效果」；定义澄清：「高是指上涨腿本身的起点，就已经涨幅比较大」。
 *   ⇒ 高 = 腿起点相对首价（发行价）已有较大涨幅 = FA `riseLegStartVsFirstPct`；短 = 腿龄 `riseLegSec` 短。
 *   样本 = 三窗基线（主包 v88：w1003 43227afc / w1019 ced31084 / w1102 a47a80a9）里执行交易的票（每票恰一条成交买信号），
 *   原料 = 成交买信号 fire 时刻 trendFactors + 票级盈亏（trades）。
 *   数据 = tmp-tallshort-extract.cjs 在 182 抽的 data/type-study/tallshort/exec-<实验8位>.json.gz。
 * 用法：node scripts/tmp-tallshort-analyze.cjs [section...]
 */
'use strict';
const path = require('path');
const fs = require('fs');
const L = require('./tmp-golden-steady-lib.cjs');
const D = path.join(__dirname, '..', 'data', 'type-study', 'tallshort');
const FILES = [['w1003', '43227afc', 'exec-43227afc.json.gz'], ['w1019', 'ced31084', 'exec-ced31084.json.gz'], ['w1102', 'a47a80a9', 'exec-a47a80a9.json.gz']];
const WINS = ['w1003', 'w1019', 'w1102'];
const argv = process.argv.slice(2);
const want = (s) => !argv.length || argv.includes(s);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const med = (a) => L.med(a.filter(isNum));
const q = (a, p) => L.q(a.filter(isNum), p);
const f1 = (x, n = 1) => (isNum(x) ? x.toFixed(n) : '—');
const f4 = (x) => (isNum(x) ? (x >= 0 ? '+' : '') + x.toFixed(4) : '—');
const sPct = (x, n = 1) => (isNum(x) ? (x >= 0 ? '+' : '') + x.toFixed(n) + '%' : '—');
const lines = []; const P = (s = '') => { console.log(s); lines.push(s); };
const TYPE_SHORT = { steady_trend_climb: '持续上涨', unfired_low_activity: '未火低活', suspected_weak_zhuang: '疑似弱庄', famous_conviction_pit: '信念坑', famous_holder_cold_pit: '冷寂坑', strongbacker_solo_dance: '独舞', normal: 'normal' };
const BIG_WIN = 30; const BIG_LOSS = -10; const SEVERE = -20;
const MOON = '0xdf4059f6d5d8ba29e98f7c9e0e07daa474677777';
const TS = 'riseLegStartVsFirstPct'; const LS = 'riseLegSec';

// ───────────────────────── 装载 ─────────────────────────
const ALL = [];
{
  const dbgAll = { firePriceExact: 0, firePriceFallback: 0, fireIdxMissing: 0 };
  for (const [win, exp8, file] of FILES) {
    const { tokens, dbg } = L.build(path.join(D, file));
    dbgAll.firePriceExact += dbg.firePriceExact; dbgAll.firePriceFallback += dbg.firePriceFallback; dbgAll.fireIdxMissing += dbg.fireIdxMissing;
    for (const t of tokens) {
      if (!t.exec || !isNum(t.roi) || !(t.buy > 0) || !t.chain || t.fireIdx < 0) { P(`  ⚠ 跳过 ${t.sym} ${t.addr} exec=${t.exec} roi=${t.roi} chain=${!!t.chain} fireIdx=${t.fireIdx}`); continue; }
      const tf = t.tf || {};
      const legSec = isNum(tf.riseLegSec) ? tf.riseLegSec : null; const ampl = isNum(tf.riseLegAmplPct) ? tf.riseLegAmplPct : null;
      const curVsLaunch = isNum(tf.currentVsLaunchPct) ? tf.currentVsLaunchPct : null;
      const sl = (t.sells || []).filter((s) => s.executed);
      const o = {
        addr: t.addr, sym: t.sym || '?', type: t.type || '(null)', window: win, exp: exp8, legId: t.legId, fireTs: t.fireTs,
        ret: t.roi * 100, pnl: t.pnl, invest: t.buy,
        holdSec: sl.length ? (Date.parse(sl[sl.length - 1].created_at) - t.fireTs) / 1000 : null,
        exit: sl.length ? String(sl[sl.length - 1].strategyName || '').split('-')[0] : '(无卖出)',
        exitFull: sl.length ? String(sl[sl.length - 1].strategyName || '') : '(无卖出)',
        nSell: sl.length,
        legSec, ampl, speed: legSec > 0 && ampl != null ? ampl / legSec * 60 : null,
        startVsFirst: isNum(tf[TS]) ? tf[TS] : null,
        // 腿起点相对地板价（currentVsLaunchPct 的锚）的涨幅：由现价相对地板涨幅与腿幅反推（非 FA 键，仅供对照）
        startVsFloor: curVsLaunch != null && ampl != null && ampl > -100 ? ((1 + curVsLaunch / 100) / (1 + ampl / 100) - 1) * 100 : null,
        curVsLaunch, curVsFloor: isNum(tf.currentVsFloorPct) ? tf.currentVsFloorPct : null,
        earlyReturn: isNum(tf.earlyReturn) ? tf.earlyReturn : null,
        chg5: tf.chg5Pct, chg10: tf.chg10Pct, chg30: tf.chg30Pct, chg60: tf.chg60Pct, chg300: tf.chg300Pct,
        conc10: isNum(tf.riseConcentrationPct) ? tf.riseConcentrationPct : null,
        legMaxGap: isNum(tf.legMaxGapSec) ? tf.legMaxGapSec : null, legGapRatio: isNum(tf.legGapRatioPct) ? tf.legGapRatioPct : null,
        blkConc: isNum(tf.tradedBlkConcPct) ? tf.tradedBlkConcPct : null, max5s: tf.max5sRisePct,
        mcapFromPeak: tf.mcapFromPeakPct, athVsFloor: tf.athVsFloorPct, age: tf.tokenAgeSec, surgeStart: tf.surgeStartSec, ma60: tf.priceMa60SlopePct,
        launchPullbackN: tf.launchPullbackN, launchMaxPullback: tf.launchMaxPullbackPct, swingDirSwitchN: tf.swingDirSwitchN,
        act30: tf.actTotalBnb30s, tradeCount: tf.tradeCount,
        r30: t.r30, r60: t.r60, r300: t.r300, gMax60: t.gMax60, gMin60: t.gMin60, gMax300: t.gMax300, gMin300: t.gMin300, tPeak300: t.tPeak300,
        p_tNewHigh3: t.fireIdx >= 0 && t.p0 > 0 ? (() => { for (let i = t.fireIdx + 1; i < t.chain.length; i++) { const c = t.chain[i]; if (c.p >= t.p0 * 1.03) return (c.t - t.fireTs) / 1000; } return null; })() : null,
        p_tBreakLow10: t.fireIdx >= 0 && t.p0 > 0 ? (() => { for (let i = t.fireIdx + 1; i < t.chain.length; i++) { const c = t.chain[i]; if (c.p <= t.p0 * 0.90) return (c.t - t.fireTs) / 1000; } return null; })() : null,
      };
      ALL.push(o);
    }
  }
  P(`装载：${ALL.length} 票｜fire tick 定位 精确 ${dbgAll.firePriceExact} / 回落 ${dbgAll.firePriceFallback} / 缺失 ${dbgAll.fireIdxMissing}`);
}
const isSteady = (o) => o.type === 'steady_trend_climb';
const hasLeg = (o) => o.legSec > 0 && o.ampl != null && o.startVsFirst != null;

// ───────────────────────── 统计小工具 ─────────────────────────
function stat(a) {
  const inv = a.reduce((s, o) => s + o.invest, 0); const pnl = a.reduce((s, o) => s + o.pnl, 0);
  const wins = a.filter((o) => o.ret > 1e-9).length;
  return { n: a.length, inv, pnl, roi: inv > 0 ? pnl / inv * 100 : null, wins, winRate: a.length ? wins / a.length * 100 : null, medRet: med(a.map((o) => o.ret)), meanRet: a.length ? a.reduce((s, o) => s + o.ret, 0) / a.length : null, bigWin: a.filter((o) => o.ret >= BIG_WIN).length, bigLoss: a.filter((o) => o.ret <= BIG_LOSS).length, severe: a.filter((o) => o.ret <= SEVERE).length };
}
const rowStat = (nm, a, all) => {
  const s = stat(a); const sa = stat(all);
  const share = sa.pnl !== 0 && isNum(s.pnl) ? (s.pnl / sa.pnl * 100) : null;
  return `  ${nm.padEnd(30)} ${String(s.n).padStart(3)} 票｜胜 ${String(s.wins).padStart(3)}/${String(s.n).padStart(3)}（${f1(s.winRate, 0).padStart(3)}%）｜Σ ${f4(s.pnl).padStart(9)} B｜ROI ${sPct(s.roi, 1).padStart(7)}｜中位 ${sPct(s.medRet).padStart(7)}｜大赢 ${String(s.bigWin).padStart(2)}｜大亏 ${String(s.bigLoss).padStart(2)}｜重亏 ${String(s.severe).padStart(2)}｜占净额 ${isNum(share) ? share.toFixed(0) + '%' : '—'}`;
};

// ───────────────────────── A 总览 ─────────────────────────
if (want('A')) {
  P(`\n${'━'.repeat(20)} A 样本总览（三窗基线·主包 v88·执行交易的票） ━`);
  P('  （大赢=收益≥+30%｜大亏=≤−10%｜重亏=≤−20%）');
  for (const w of [...WINS, 'ALL']) { const a = w === 'ALL' ? ALL : ALL.filter((o) => o.window === w); P(rowStat(`${w}`, a, a)); }
  P('\n· 按点位类型');
  const types = [...new Set(ALL.map((o) => o.type))];
  for (const ty of types) P(rowStat(`${TYPE_SHORT[ty] || ty}`, ALL.filter((o) => o.type === ty), ALL));
  P(rowStat('（合计）', ALL, ALL));
  P('\n· 买点所在上涨腿的形态分布（仅买点处于上涨腿且有腿起点读数的票）——四分位 Q1 / 中位 / Q3');
  P(`  ${'类型'.padEnd(10)}${'票'.padStart(4)}${'无腿'.padStart(5)}${'腿起点vs首价 %'.padStart(22)}${'腿龄 s'.padStart(22)}${'腿幅 %'.padStart(22)}${'速度%/min'.padStart(22)}${'票龄 s'.padStart(22)}`);
  for (const ty of [...types, 'ALL']) {
    const a = ty === 'ALL' ? ALL : ALL.filter((o) => o.type === ty);
    const lg = a.filter(hasLeg);
    const c = (k) => `${f1(q(lg.map((o) => o[k]), 0.25), 0)} / ${f1(med(lg.map((o) => o[k])), 0)} / ${f1(q(lg.map((o) => o[k]), 0.75), 0)}`.padStart(22);
    P(`  ${(TYPE_SHORT[ty] || ty).padEnd(10)}${String(a.length).padStart(4)}${String(a.filter((o) => !(o.legSec > 0)).length).padStart(5)}${c('startVsFirst')}${c('legSec')}${c('ampl')}${c('speed')}${c('age')}`);
  }
  const m = ALL.find((o) => o.addr === MOON);
  if (m) {
    P(`\n· 案源 Moonbix（${m.window} / ${TYPE_SHORT[m.type]}）：腿起点 vs 首价 ${f1(m.startVsFirst)}%｜腿龄 ${f1(m.legSec)}s｜腿幅 ${f1(m.ampl)}%｜速度 ${f1(m.speed)}%/min｜现价 vs 地板 ${f1(m.curVsLaunch)}%｜earlyReturn ${f1(m.earlyReturn)}%｜票龄 ${f1(m.age, 0)}s｜收益 ${sPct(m.ret)}｜${m.exitFull}｜持有 ${f1(m.holdSec, 0)}s`);
    for (const [scope, a] of [['持续上涨·有腿', ALL.filter((o) => isSteady(o) && hasLeg(o))], ['全部类型·有腿', ALL.filter(hasLeg)]]) {
      const pctRank = (k) => { const v = a.map((o) => o[k]).filter(isNum).sort((x, y) => x - y); return m[k] == null ? '—' : `${(v.filter((x) => x < m[k]).length / v.length * 100).toFixed(0)}%`; };
      P(`    在「${scope}」${a.length} 票里的分位（低于它的票占比）：腿起点vs首价 ${pctRank('startVsFirst')}｜腿龄 ${pctRank('legSec')}｜腿幅 ${pctRank('ampl')}｜速度 ${pctRank('speed')}｜票龄 ${pctRank('age')}`);
    }
  }
}

// ───────────────────────── B 二维网格：腿起点高度 × 腿龄 ─────────────────────────
function grid(title, a, hiEdges, secEdges, hiKey = 'startVsFirst') {
  P(`\n· ${title}（${a.length} 票）——行=腿起点相对首价涨幅 ${hiKey === 'startVsFirst' ? 'riseLegStartVsFirstPct' : '（地板价锚，反推）'} %，列=腿龄 riseLegSec s；格内：票数｜胜率｜中位收益｜Σ PnL B｜大赢/大亏`);
  const colW = 30;
  const secLbl = []; for (let j = 0; j < secEdges.length - 1; j++) secLbl.push(j === 0 ? `<${secEdges[1]}s` : j === secEdges.length - 2 ? `≥${secEdges[j]}s` : `${secEdges[j]}~${secEdges[j + 1]}s`);
  P(`  ${'腿起点 ＼ 腿龄'.padEnd(16)}${secLbl.map((s) => s.padStart(colW)).join('')}${'合计'.padStart(colW)}`);
  const cell = (c, withCnt = true) => (c.length ? `${withCnt ? c.length + '｜' : ''}${f1(stat(c).winRate, 0)}%｜${sPct(stat(c).medRet, 0)}｜${f4(stat(c).pnl)}${withCnt ? '｜' + stat(c).bigWin + '/' + stat(c).bigLoss : ''}` : '·');
  for (let i = 0; i < hiEdges.length - 1; i++) {
    const lo = i === 0 ? -Infinity : hiEdges[i]; const hi = i === hiEdges.length - 2 ? Infinity : hiEdges[i + 1];
    const lbl = (i === 0 ? `<${hiEdges[1]}` : i === hiEdges.length - 2 ? `≥${hiEdges[i]}` : `${hiEdges[i]}~${hiEdges[i + 1]}`) + '%';
    let line = `  ${lbl.padEnd(16)}`; const rowAll = [];
    for (let j = 0; j < secEdges.length - 1; j++) {
      const slo = j === 0 ? -Infinity : secEdges[j]; const shi = j === secEdges.length - 2 ? Infinity : secEdges[j + 1];
      const c = a.filter((o) => o[hiKey] >= lo && o[hiKey] < hi && o.legSec >= slo && o.legSec < shi);
      rowAll.push(...c);
      line += cell(c).padStart(colW);
    }
    P(line + cell(rowAll, false).padStart(colW));
  }
  let line = `  ${'合计'.padEnd(16)}`;
  for (let j = 0; j < secEdges.length - 1; j++) {
    const slo = j === 0 ? -Infinity : secEdges[j]; const shi = j === secEdges.length - 2 ? Infinity : secEdges[j + 1];
    line += cell(a.filter((o) => o.legSec >= slo && o.legSec < shi), false).padStart(colW);
  }
  P(line);
}
if (want('B')) {
  P(`\n${'━'.repeat(20)} B 「腿起点高 × 腿短」二维网格 ━`);
  const HI = [0, 5, 10, 15, 20, 30];
  grid('持续上涨 steady_trend_climb·买点处于上涨腿', ALL.filter((o) => isSteady(o) && hasLeg(o)), HI, [15, 30, 45, 60, 90, 120]);
  grid('全部类型·买点处于上涨腿', ALL.filter(hasLeg), HI, [0, 15, 30, 45, 60, 90, 120]);
  grid('持续上涨·腿起点改按地板价（currentVsLaunchPct 的锚）反推', ALL.filter((o) => isSteady(o) && hasLeg(o) && o.startVsFloor != null), [0, 10, 20, 30, 40, 50], [15, 30, 45, 60, 90, 120], 'startVsFloor');
  P('\n· 对照：腿幅（riseLegAmplPct，腿自身涨了多少）× 腿龄——持续上涨');
  grid('持续上涨·腿幅 × 腿龄', ALL.filter((o) => isSteady(o) && hasLeg(o)), [5, 15, 25, 35, 45], [15, 30, 45, 60, 90, 120], 'ampl');
  P('\n· 无上涨腿（riseLegSec=0，买点在下跌腿里）的票：');
  for (const ty of [...new Set(ALL.map((o) => o.type))]) { const a = ALL.filter((o) => o.type === ty && !(o.legSec > 0)); if (a.length) P(rowStat(`${TYPE_SHORT[ty] || ty}`, a, ALL)); }
}

// ───────────────────────── C 拆解：只高 / 只短 / 高且短 ─────────────────────────
if (want('C')) {
  P(`\n${'━'.repeat(20)} C 拆解：「只高」「只短」「高且短」各自的结果（持续上涨·有腿） ━`);
  const a = ALL.filter((o) => isSteady(o) && hasLeg(o));
  P(rowStat('（持续上涨·有腿 全部）', a, a));
  P(rowStat('（持续上涨·无腿 4 票）', ALL.filter((o) => isSteady(o) && !(o.legSec > 0)), a));
  for (const hi of [5, 10, 15, 20]) P(rowStat(`只高：腿起点 ≥ +${hi}%`, a.filter((o) => o.startVsFirst >= hi), a));
  P('');
  for (const s of [30, 45, 60, 90]) P(rowStat(`只短：腿龄 < ${s}s`, a.filter((o) => o.legSec < s), a));
  P('');
  for (const s of [30, 45, 60, 90]) P(rowStat(`只长：腿龄 ≥ ${s}s`, a.filter((o) => o.legSec >= s), a));
  P('\n· 四象限（按组内中位数切分：腿起点 ≥ 中位=高，腿龄 < 中位=短）');
  const mH = med(a.map((o) => o.startVsFirst)); const mS = med(a.map((o) => o.legSec));
  P(`  腿起点中位 ${f1(mH)}%｜腿龄中位 ${f1(mS, 0)}s`);
  P(rowStat('高而短', a.filter((o) => o.startVsFirst >= mH && o.legSec < mS), a));
  P(rowStat('高而长', a.filter((o) => o.startVsFirst >= mH && o.legSec >= mS), a));
  P(rowStat('不高而短', a.filter((o) => o.startVsFirst < mH && o.legSec < mS), a));
  P(rowStat('不高而长', a.filter((o) => o.startVsFirst < mH && o.legSec >= mS), a));
  P('  逐窗 Σ PnL B / 票数（用全组中位切分）：');
  for (const w of WINS) {
    const aw = a.filter((o) => o.window === w);
    const cell = (f) => { const c = aw.filter(f); return `${f4(stat(c).pnl)}/${c.length}（胜${stat(c).wins}）`.padStart(22); };
    P(`    ${w}：高而短${cell((o) => o.startVsFirst >= mH && o.legSec < mS)}｜高而长${cell((o) => o.startVsFirst >= mH && o.legSec >= mS)}｜不高而短${cell((o) => o.startVsFirst < mH && o.legSec < mS)}｜不高而长${cell((o) => o.startVsFirst < mH && o.legSec >= mS)}`);
  }
  P('  秩相关（Spearman，因子 vs 票收益率）：');
  for (const k of ['startVsFirst', 'legSec', 'ampl', 'speed', 'curVsLaunch', 'earlyReturn', 'age', 'athVsFloor', 'mcapFromPeak', 'launchPullbackN', 'chg60', 'chg30']) {
    const parts = ['ALL', ...WINS].map((w) => { const aw = w === 'ALL' ? a : a.filter((o) => o.window === w); const r = L.spearman(aw.map((o) => o[k]), aw.map((o) => o.ret)); return `${w} ${r == null ? '—' : (r >= 0 ? '+' : '') + r.toFixed(2)}`; });
    P(`    ${k.padEnd(16)} ${parts.join('｜')}`);
  }
  P('  偏相关对照（控制腿龄后，腿起点与收益的秩相关；按腿龄三分层内分别算再等权平均）：');
  {
    const s1 = a.filter((o) => o.legSec < 45); const s2 = a.filter((o) => o.legSec >= 45 && o.legSec < 90); const s3 = a.filter((o) => o.legSec >= 90);
    const parts = [s1, s2, s3].map((g, i) => `腿龄${['<45s', '45~90s', '≥90s'][i]}(${g.length}) ${L.spearman(g.map((o) => o.startVsFirst), g.map((o) => o.ret))?.toFixed(2) ?? '—'}`);
    const parts2 = [s1, s2, s3].map((g, i) => `腿龄${['<45s', '45~90s', '≥90s'][i]}(${g.length}) ${L.spearman(g.map((o) => o.legSec), g.map((o) => o.ret))?.toFixed(2) ?? '—'}`);
    P(`    腿起点：${parts.join('｜')}`);
    P(`    腿龄　：${parts2.join('｜')}`);
  }
}

// ───────────────────────── D 候选规则静态效果 ─────────────────────────
if (want('D')) {
  P(`\n${'━'.repeat(20)} D 「腿起点高 ∧ 腿短」候选规则的静态效果（命中的票不买、其余不变；静态≠引擎——臂拒后 fpRetry 会按当刻因子重评） ━`);
  const scopes = [['持续上涨', ALL.filter(isSteady)], ['全部类型', ALL]];
  const rules = [];
  for (const [h, s] of [[5, 30], [5, 45], [5, 60], [10, 30], [10, 45], [10, 60], [15, 30], [15, 45], [15, 60], [20, 30], [20, 45], [20, 60]]) rules.push([`起点≥+${h}% ∧ 腿龄<${s}s`, (o) => hasLeg(o) && o.startVsFirst >= h && o.legSec < s]);
  for (const s of [30, 45, 60]) rules.push([`腿龄<${s}s（不限起点，含无腿）`, (o) => o.legSec < s]);
  for (const h of [10, 15, 20]) rules.push([`起点≥+${h}%（不限腿龄）`, (o) => hasLeg(o) && o.startVsFirst >= h]);
  for (const [nm, base] of scopes) {
    const b = stat(base);
    P(`\n· ${nm}：基线 ${b.n} 票｜Σ ${f4(b.pnl)} B｜ROI ${sPct(b.roi, 2)}｜胜率 ${f1(b.winRate, 1)}%｜大亏 ${b.bigLoss}`);
    P(`  ${'规则'.padEnd(28)}${'拦掉'.padStart(5)}${'其中胜'.padStart(6)}${'大赢'.padStart(5)}${'大亏'.padStart(5)}${'被拦Σ PnL'.padStart(12)}${'被拦中位'.padStart(10)}${'拦后Σ'.padStart(11)}${'拦后ROI'.padStart(10)}${'ROI 变化'.padStart(10)}  逐窗被拦Σ(票数/其中胜)`);
    for (const [nm2, f] of rules) {
      const hit = base.filter(f); const rest = base.filter((o) => !f(o)); const sh = stat(hit); const sr = stat(rest);
      const pw = WINS.map((w) => { const c = hit.filter((o) => o.window === w); return `${f4(stat(c).pnl)}(${c.length}/${stat(c).wins})`; });
      P(`  ${nm2.padEnd(28)}${String(sh.n).padStart(5)}${String(sh.wins).padStart(6)}${String(sh.bigWin).padStart(5)}${String(sh.bigLoss).padStart(5)}${f4(sh.pnl).padStart(12)}${sPct(sh.medRet, 0).padStart(10)}${f4(sr.pnl).padStart(11)}${sPct(sr.roi, 2).padStart(10)}${sPct(sr.roi - b.roi, 2).padStart(10)}  ${pw.join(' ')}`);
    }
  }
}

// ───────────────────────── E 稳健性：嵌套留一窗 + 随机假世界 ─────────────────────────
if (want('E')) {
  const H_EDGES = [5, 8, 10, 12, 15, 20, 25, 30]; const S_EDGES = [15, 30, 45, 60, 90];
  const famHS = []; for (const h of H_EDGES) for (const s of S_EDGES) famHS.push({ f: (o) => hasLeg(o) && o.startVsFirst >= h && o.legSec < s, tag: `起点≥${h}∧腿龄<${s}` });
  const famS = S_EDGES.map((s) => ({ f: (o) => o.legSec < s, tag: `腿龄<${s}` }));
  for (const [nm, a] of [['持续上涨', ALL.filter(isSteady)], ['全部类型', ALL]]) {
    P(`\n${'━'.repeat(20)} E 稳健性·${nm}（${a.length} 票）——「选规则」只在训练集做（标准=被拦票 Σ PnL 最小），再到留出集验证 ━`);
    const run = (fam, label) => {
      const pick = (arr) => { let best = null; for (const r of fam) { const h = arr.filter(r.f); const v = h.reduce((s, o) => s + o.pnl, 0); if (!best || v < best.v) best = { v, r, n: h.length }; } return best; };
      const real = pick(a);
      P(`  〔${label}：${fam.length} 条规则〕全样本最优：${real.r.tag} → 被拦 ${real.n} 票 Σ ${f4(real.v)} B`);
      const NW = 3000; let ge = 0; const fals = []; let seed = 20261202; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
      for (let k = 0; k < NW; k++) {
        const rets = a.map((o) => o.ret);
        for (let i = rets.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = rets[i]; rets[i] = rets[j]; rets[j] = t; }
        const perm = a.map((o, i) => ({ pnl: rets[i] / 100 * o.invest, startVsFirst: o.startVsFirst, legSec: o.legSec, ampl: o.ampl }));
        const b = pick(perm); fals.push(b.v); if (b.v <= real.v) ge++;
      }
      fals.sort((x, y) => x - y);
      P(`    随机假世界 ${NW} 次（票内收益率置换、同一套选规则流程）：假世界最优被拦Σ 中位 ${f4(fals[NW >> 1])} B｜5% 分位 ${f4(fals[Math.floor(NW * 0.05)])} B｜假世界不差于真世界的占比 p=${(ge / NW).toFixed(3)}`);
      let tot = 0; const parts = [];
      for (const w of WINS) {
        const tr = a.filter((o) => o.window !== w); const te = a.filter((o) => o.window === w);
        const best = pick(tr); const h = te.filter(best.r.f); const s = stat(h); tot += s.pnl;
        parts.push(`留出 ${w}：训练选「${best.r.tag}」→ 留出被拦 ${s.n} 票 Σ ${f4(s.pnl)} B（胜 ${s.wins} 大亏 ${s.bigLoss}）`);
      }
      P(`    嵌套留一窗：`); for (const s of parts) P(`      ${s}`);
      P(`    三折合计被拦 Σ ${f4(tot)} B（负=拦掉的是亏钱票，正=拦掉的是赚钱票）`);
    };
    run(famHS, '腿起点高 × 腿短 族');
    run(famS, '只看腿短 族');
  }
}

// ───────────────────────── F 逐票清单 ─────────────────────────
if (want('F')) {
  const list = (title, a) => {
    P(`\n· ${title}（${a.length} 票；Σ ${f4(stat(a).pnl)} B｜胜 ${stat(a).wins}｜中位 ${sPct(stat(a).medRet)}）`);
    for (const o of [...a].sort((x, y) => y.startVsFirst - x.startVsFirst || x.legSec - y.legSec)) {
      P(`    ${o.sym.padEnd(12).slice(0, 12)} ${o.addr.slice(0, 8)}…${o.addr.slice(-4)} ${o.window} ${(TYPE_SHORT[o.type] || o.type).padEnd(5)} 腿起点 ${sPct(o.startVsFirst, 0).padStart(6)} 腿龄 ${String(Math.round(o.legSec)).padStart(4)}s 腿幅 ${f1(o.ampl, 0).padStart(4)}% 票龄 ${String(Math.round(o.age)).padStart(4)}s → 收益 ${sPct(o.ret, 1).padStart(8)} ${f4(o.pnl).padStart(9)}B ${o.exit} 持有${String(Math.round(o.holdSec || 0)).padStart(4)}s｜买后 60s ${sPct(o.r60, 0).padStart(6)}｜5分 最高${sPct(o.gMax300, 0)} 最低${sPct(o.gMin300, 0)}`);
    }
  };
  P(`\n${'━'.repeat(20)} F 逐票清单 ━`);
  list('持续上涨·高而短（腿起点≥+10% ∧ 腿龄<45s）', ALL.filter((o) => isSteady(o) && hasLeg(o) && o.startVsFirst >= 10 && o.legSec < 45));
  list('持续上涨·腿短但起点不高（腿起点<+10% ∧ 腿龄<45s）', ALL.filter((o) => isSteady(o) && hasLeg(o) && o.startVsFirst < 10 && o.legSec < 45));
  list('持续上涨·起点高但腿不短（腿起点≥+10% ∧ 腿龄≥45s）', ALL.filter((o) => isSteady(o) && hasLeg(o) && o.startVsFirst >= 10 && o.legSec >= 45));
}

// ───────────────────────── G 形态刻画 ─────────────────────────
if (want('G')) {
  P(`\n${'━'.repeat(20)} G 「高而短」票的形态刻画（持续上涨·有腿） ━`);
  const a = ALL.filter((o) => isSteady(o) && hasLeg(o));
  const g1 = a.filter((o) => o.startVsFirst >= 10 && o.legSec < 45); const g0 = a.filter((o) => !(o.startVsFirst >= 10 && o.legSec < 45));
  const dist = (nm, arr) => `${f1(q(arr, 0.25), 0)} / ${f1(med(arr), 0)} / ${f1(q(arr, 0.75), 0)}`;
  const cmp = (k, label, f = (o) => o[k]) => {
    const r1 = g1.map(f).filter(isNum); const r0 = g0.map(f).filter(isNum);
    P(`    ${label.padEnd(22)} 高而短 ${dist('', r1).padStart(18)} ｜ 其余 ${dist('', r0).padStart(18)}`);
  };
  P('  （Q1 / 中位 / Q3）');
  for (const [k, label] of [['legSec', '腿龄 s'], ['startVsFirst', '腿起点 vs 首价 %'], ['ampl', '腿幅 %'], ['speed', '速度 %/min'], ['age', '票龄 s'], ['curVsLaunch', '现价 vs 地板 %'], ['earlyReturn', 'earlyReturn %'], ['athVsFloor', 'ATH vs 地板 %'], ['mcapFromPeak', '距峰值 %'], ['launchPullbackN', '发行后回调次数'], ['launchMaxPullback', '最大回调 %'], ['conc10', '10 秒桶集中度 %'], ['act30', '近 30s 成交额 B'], ['tradeCount', '成交笔数'], ['holdSec', '持有 s'], ['ret', '收益 %'], ['r60', '买后 60s %'], ['gMax300', '买后 5 分最高 %'], ['gMin300', '买后 5 分最低 %'], ['tPeak300', '5 分内高点出现秒'], ['p_tNewHigh3', '首次 +3% 秒'], ['p_tBreakLow10', '首次 −10% 秒']]) cmp(k, label);
  P('\n  离场腿分布：');
  const exits = [...new Set(a.map((o) => o.exit))];
  P(`    ${'离场腿'.padEnd(16)}${'高而短'.padStart(10)}${'其余'.padStart(10)}`);
  for (const e of exits) P(`    ${e.padEnd(16)}${String(g1.filter((o) => o.exit === e).length).padStart(10)}${String(g0.filter((o) => o.exit === e).length).padStart(10)}`);
  P('\n  买后路径（相对买价）：');
  P(`    ${''.padEnd(16)}${'高而短'.padStart(24)}${'其余'.padStart(24)}`);
  for (const [label, f] of [['买后 30s 涨幅 %', (o) => o.r30], ['买后 60s 涨幅 %', (o) => o.r60], ['买后 5 分涨幅 %', (o) => o.r300], ['5 分内最高 %', (o) => o.gMax300], ['5 分内最低 %', (o) => o.gMin300], ['首次 −10% 用时 s', (o) => o.p_tBreakLow10], ['首次 +3% 用时 s', (o) => o.p_tNewHigh3]]) {
    P(`    ${label.padEnd(16)}${dist('', g1.map(f).filter(isNum)).padStart(24)}${dist('', g0.map(f).filter(isNum)).padStart(24)}`);
  }
  P(`    60 秒内曾 ≤−10%：高而短 ${g1.filter((o) => o.p_tBreakLow10 != null && o.p_tBreakLow10 <= 60).length}/${g1.length}｜其余 ${g0.filter((o) => o.p_tBreakLow10 != null && o.p_tBreakLow10 <= 60).length}/${g0.length}`);
  P(`    5 分钟内曾 ≥+20%：高而短 ${g1.filter((o) => o.gMax300 >= 20).length}/${g1.length}｜其余 ${g0.filter((o) => o.gMax300 >= 20).length}/${g0.length}`);
}

// ───────────────────────── H 底部 vs 高位 × 小幅 vs 大幅 × 腿龄；腿龄与票龄交叉；精确检验 ─────────────────────────
if (want('H')) {
  const a = ALL.filter((o) => isSteady(o) && hasLeg(o));
  P(`\n${'━'.repeat(20)} H 「从底部、较小涨幅上来的腿」vs「起点已高的腿」（持续上涨·有腿 ${a.length} 票） ━`);
  P('  规则：起点 = 腿起点相对首价（riseLegStartVsFirstPct）；底部 = 起点 <+10%；高 = 起点 ≥+10%；小幅 = 腿幅 <20%；大幅 = 腿幅 ≥20%');
  for (const [snm, sf] of [['底部（起点<+10%）', (o) => o.startVsFirst < 10], ['高（起点≥+10%）', (o) => o.startVsFirst >= 10]]) {
    for (const [anm, af] of [['小幅（腿幅<20%）', (o) => o.ampl < 20], ['大幅（腿幅≥20%）', (o) => o.ampl >= 20]]) {
      const g = a.filter((o) => sf(o) && af(o));
      P(`\n  ■ ${snm} ∧ ${anm}：${g.length} 票｜胜 ${stat(g).wins}（${f1(stat(g).winRate, 0)}%）｜Σ ${f4(stat(g).pnl)} B｜ROI ${sPct(stat(g).roi, 1)}｜中位 ${sPct(stat(g).medRet)}｜大赢 ${stat(g).bigWin}｜大亏 ${stat(g).bigLoss}`);
      for (const [lnm, lf] of [['腿龄 <30s', (o) => o.legSec < 30], ['腿龄 30~45s', (o) => o.legSec >= 30 && o.legSec < 45], ['腿龄 45~90s', (o) => o.legSec >= 45 && o.legSec < 90], ['腿龄 ≥90s', (o) => o.legSec >= 90]]) P(rowStat(`    ${lnm}`, g.filter(lf), a).replace(/｜占净额.*$/, ''));
    }
  }
  P('\n· 「从底部」按地板价（最低价）口径再切一次：起点相对地板 <+10% / ≥10%（持续上涨·有腿）');
  for (const [snm, sf] of [['底部（起点较地板<+10%）', (o) => o.startVsFloor < 10], ['高（起点较地板≥+10%）', (o) => o.startVsFloor >= 10], ['很高（起点较地板≥+30%）', (o) => o.startVsFloor >= 30]]) {
    const g = a.filter((o) => sf(o) && o.startVsFloor != null);
    P(`  ■ ${snm}：${g.length} 票｜胜 ${stat(g).wins}（${f1(stat(g).winRate, 0)}%）｜Σ ${f4(stat(g).pnl)} B｜ROI ${sPct(stat(g).roi, 1)}｜中位 ${sPct(stat(g).medRet)}｜大赢 ${stat(g).bigWin}｜大亏 ${stat(g).bigLoss}`);
    for (const [lnm, lf] of [['腿龄 <30s', (o) => o.legSec < 30], ['腿龄 30~45s', (o) => o.legSec >= 30 && o.legSec < 45], ['腿龄 ≥45s', (o) => o.legSec >= 45]]) P(rowStat(`    ${lnm}`, g.filter(lf), a).replace(/｜占净额.*$/, ''));
  }
  P('\n· 腿短是不是「票太年轻」的代理？持续上涨·有腿：腿龄 × 票龄 交叉');
  for (const [anm, af] of [['票龄 <120s', (o) => o.age < 120], ['票龄 120~180s', (o) => o.age >= 120 && o.age < 180], ['票龄 ≥180s', (o) => o.age >= 180]]) {
    const g = a.filter(af);
    P(`  ■ ${anm}：${g.length} 票｜胜 ${stat(g).wins}（${f1(stat(g).winRate, 0)}%）｜Σ ${f4(stat(g).pnl)} B｜ROI ${sPct(stat(g).roi, 1)}｜中位 ${sPct(stat(g).medRet)}`);
    for (const [lnm, lf] of [['腿龄 <30s', (o) => o.legSec < 30], ['腿龄 30~45s', (o) => o.legSec >= 30 && o.legSec < 45], ['腿龄 ≥45s', (o) => o.legSec >= 45]]) P(rowStat(`    ${lnm}`, g.filter(lf), a).replace(/｜占净额.*$/, ''));
  }
  P('\n· 只拦「年轻票的短腿」vs「全部短腿」（持续上涨，静态）：');
  for (const [nm2, f] of [['票龄<120s ∧ 腿龄<30s', (o) => o.age < 120 && o.legSec < 30], ['票龄≥120s ∧ 腿龄<30s', (o) => o.age >= 120 && o.legSec < 30], ['腿龄<30s（全部）', (o) => o.legSec < 30], ['票龄<120s（不限腿龄）', (o) => o.age < 120]]) P(rowStat(nm2, ALL.filter(isSteady).filter(f), ALL.filter(isSteady)));
  // Fisher 精确检验（双尾）+ 大亏集中度置换检验
  const lgam = (x) => { let r = 0; for (let i = 2; i <= x; i++) r += Math.log(i); return r; };
  const logC = (n, k) => lgam(n) - lgam(k) - lgam(n - k);
  const fisher = (a1, b1, a2, b2) => { // 2x2: [[a1,b1],[a2,b2]] 双尾
    const n = a1 + b1 + a2 + b2; const r1 = a1 + b1; const c1 = a1 + a2;
    const p = (x) => Math.exp(logC(r1, x) + logC(n - r1, c1 - x) - logC(n, c1));
    const p0 = p(a1); let s = 0; const lo = Math.max(0, c1 - (n - r1)); const hi = Math.min(r1, c1);
    for (let x = lo; x <= hi; x++) if (p(x) <= p0 * (1 + 1e-9)) s += p(x);
    return Math.min(1, s);
  };
  const base = ALL.filter(isSteady);
  P('\n· 胜率差的 Fisher 精确检验（双尾）与大亏集中度（持续上涨 260 票，胜 129、大亏 77）：');
  for (const [nm2, f] of [['高而短：起点≥+10% ∧ 腿龄<45s', (o) => hasLeg(o) && o.startVsFirst >= 10 && o.legSec < 45], ['高而短：起点≥+15% ∧ 腿龄<45s', (o) => hasLeg(o) && o.startVsFirst >= 15 && o.legSec < 45], ['高而短：起点≥+15% ∧ 腿龄<30s', (o) => hasLeg(o) && o.startVsFirst >= 15 && o.legSec < 30], ['腿短：腿龄<45s（不限起点）', (o) => o.legSec < 45], ['腿短：腿龄<30s（不限起点，含无腿）', (o) => o.legSec < 30], ['不高而短：起点<+10% ∧ 腿龄<30s', (o) => hasLeg(o) && o.startVsFirst < 10 && o.legSec < 30]]) {
    const h = base.filter(f); const r = base.filter((o) => !f(o)); const sh = stat(h); const sr = stat(r);
    const pw = fisher(sh.wins, sh.n - sh.wins, sr.wins, sr.n - sr.wins);
    // 大亏集中度：随机抽同样多票，含 ≥ 实际大亏数的概率（超几何，精确）
    const N = base.length; const K = stat(base).bigLoss; const n = sh.n; const k = sh.bigLoss;
    const pmf = (x) => Math.exp(logC(K, x) + logC(N - K, n - x) - logC(N, n));
    let pg = 0; for (let x = k; x <= Math.min(K, n); x++) pg += pmf(x);
    P(`    ${nm2.padEnd(30)} 命中 ${String(n).padStart(2)} 票 胜 ${String(sh.wins).padStart(2)}（${f1(sh.winRate, 0)}%）vs 其余 ${sr.wins}/${sr.n}（${f1(sr.winRate, 0)}%）→ Fisher p=${pw.toFixed(3)}｜大亏 ${k}/${n}（全样本大亏率 ${f1(K / N * 100, 0)}%，随机抽同数票 ≥ 此大亏数的概率 p=${pg.toFixed(3)}）`);
  }
}

// ───────────────────────── I 按类型：「腿短」是不是只有持续上涨才差 ─────────────────────────
if (want('I')) {
  P(`\n${'━'.repeat(20)} I 按点位类型看「腿短」（腿龄<30s / 30~45s）与「高而短」——判断规则该不该只限持续上涨 ━`);
  for (const ty of [...new Set(ALL.map((o) => o.type))]) {
    const a = ALL.filter((o) => o.type === ty);
    if (a.length < 5) continue;
    P(`\n· ${TYPE_SHORT[ty] || ty}（${a.length} 票）`);
    P(rowStat('  全部', a, a));
    P(rowStat('  腿龄<30s（含无腿）', a.filter((o) => o.legSec < 30), a));
    P(rowStat('  腿龄 30~45s', a.filter((o) => o.legSec >= 30 && o.legSec < 45), a));
    P(rowStat('  腿龄 ≥45s', a.filter((o) => o.legSec >= 45), a));
    P(rowStat('  高而短：起点≥+10% ∧ 腿龄<45s', a.filter((o) => hasLeg(o) && o.startVsFirst >= 10 && o.legSec < 45), a));
    P(rowStat('  高而不短：起点≥+10% ∧ 腿龄≥45s', a.filter((o) => hasLeg(o) && o.startVsFirst >= 10 && o.legSec >= 45), a));
  }
}

// ───────────────────────── J 腿龄 5 秒细桶（持续上涨）：30 秒这条线是断崖还是渐变 ─────────────────────────
if (want('J')) {
  const base = ALL.filter(isSteady);
  P(`\n${'━'.repeat(20)} J 持续上涨·腿龄 5 秒细桶（含无腿 4 票） ━`);
  P(`  ${'腿龄'.padEnd(12)}${'票'.padStart(4)}${'胜'.padStart(5)}${'胜率'.padStart(7)}${'Σ PnL B'.padStart(11)}${'中位'.padStart(8)}${'大赢'.padStart(5)}${'大亏'.padStart(5)}  逐窗 Σ(票)`);
  const bins = [['无腿(=0)', (o) => o.legSec === 0]]; for (let lo = 15; lo < 60; lo += 5) bins.push([`${lo}~${lo + 5}s`, (o) => o.legSec >= lo && o.legSec < lo + 5]); bins.push(['≥60s', (o) => o.legSec >= 60]);
  for (const [nm, f] of bins) { const c = base.filter(f); const st = stat(c); P(`  ${nm.padEnd(12)}${String(st.n).padStart(4)}${String(st.wins).padStart(5)}${(f1(st.winRate, 0) + '%').padStart(7)}${f4(st.pnl).padStart(11)}${sPct(st.medRet, 0).padStart(8)}${String(st.bigWin).padStart(5)}${String(st.bigLoss).padStart(5)}  ${WINS.map((w) => { const x = c.filter((o) => o.window === w); return `${f4(stat(x).pnl)}(${x.length})`; }).join(' ')}`); }
  P('\n  累计（腿龄 < X）：');
  for (const X of [15, 25, 30, 35, 40, 45, 50, 60]) { const c = base.filter((o) => o.legSec < X); const st = stat(c); const r = stat(base.filter((o) => o.legSec >= X)); P(`    <${String(X).padStart(2)}s：拦 ${String(st.n).padStart(2)} 票｜胜 ${st.wins}｜被拦Σ ${f4(st.pnl).padStart(9)} B｜大赢 ${st.bigWin} 大亏 ${st.bigLoss}｜留下 ROI ${sPct(r.roi, 2)}（基线 +15.52%）｜逐窗 ${WINS.map((w) => { const x = c.filter((o) => o.window === w); return `${f4(stat(x).pnl)}(${x.length})`; }).join(' ')}`); }
}

// ───────────────────────── K 「等腿长到 30 秒再买」粗估 + surgeStartSec 对照（持续上涨） ─────────────────────────
if (want('K')) {
  const base = ALL.filter(isSteady);
  P(`\n${'━'.repeat(20)} K 短腿票的腿能不能活到 30 秒（粗估：腿起点=fire−腿龄、起点价由腿幅反推；可靠价链上自腿起点起任一笔较运行最高价回落 ≥5% 即判腿断）+ surgeStartSec 对照 ━`);
  const short = base.filter((o) => o.legSec > 0 && o.legSec < 30);
  const recs = new Map(); for (const [win, exp8, file] of FILES) { const { tokens } = L.build(path.join(D, file)); for (const t of tokens) if (t.exec) recs.set(t.addr, t); }
  const out = [];
  for (const o of short) {
    const t = recs.get(o.addr); const legStartTs = o.fireTs - o.legSec * 1000; const legP = t.p0 / (1 + o.ampl / 100);
    let mx = legP; let brokenAt = null; let px30 = null;
    for (let i = 0; i < t.chain.length; i++) { const c = t.chain[i]; if (c.t <= legStartTs) continue; if (c.t > legStartTs + 30000) break; if (c.p > mx) mx = c.p; if (brokenAt === null && c.p <= mx * 0.95) brokenAt = (c.t - legStartTs) / 1000; px30 = c.p; }
    // 30 秒处的最近价（含恰在 30 秒前的最后一笔）
    let last = null; for (const c of t.chain) { if (c.t > legStartTs + 30000) break; last = c; }
    out.push({ o, brokenAt, survived: brokenAt === null, px30: last ? last.p : null, t30: last ? (last.t - legStartTs) / 1000 : null });
  }
  const S = (a) => { const st = stat(a.map((x) => x.o)); return `${String(a.length).padStart(2)} 张｜胜 ${String(st.wins).padStart(2)}｜Σ ${f4(st.pnl).padStart(9)} B｜大赢 ${st.bigWin}｜大亏 ${st.bigLoss}`; };
  P(`  短腿（0<腿龄<30s）持续上涨 ${short.length} 张：`);
  P(`    腿在 30 秒前就断（≥5% 回落）的：${S(out.filter((x) => !x.survived))}`);
  P(`    腿活到 30 秒的　　　　　　　　：${S(out.filter((x) => x.survived))}`);
  P('  逐票（按原收益降序）：');
  for (const x of [...out].sort((a, b) => b.o.ret - a.o.ret)) {
    P(`    ${x.o.sym.padEnd(12).slice(0, 12)} ${x.o.window} 腿龄 ${String(Math.round(x.o.legSec)).padStart(3)}s 腿幅 ${f1(x.o.ampl, 0).padStart(3)}% → 原收益 ${sPct(x.o.ret, 1).padStart(7)}｜${x.survived ? `腿活到 30s，30s 处价较原买价 ${sPct((x.px30 / recs.get(x.o.addr).p0 - 1) * 100, 1)}` : `腿在 ${f1(x.brokenAt, 0)}s 断`}｜原离场 ${x.o.exit}`);
  }
  P('\n· 对照：改用 surgeStartSec（最近拉升段起点距今）当「短」的量——持续上涨·有腿');
  { const a = base.filter(hasLeg); const s = (o) => o.surgeStart; for (const [lo, hi] of [[0, 15], [15, 30], [30, 45], [45, 60], [60, 90], [90, 120], [120, Infinity]]) P(rowStat(`surgeStartSec ${lo}~${hi === Infinity ? '∞' : hi}s`, a.filter((o) => isNum(s(o)) && s(o) >= lo && s(o) < hi), base)); P(rowStat('surgeStartSec 缺失（null）', a.filter((o) => !isNum(s(o))), base)); }
  P('  腿龄与 surgeStartSec 的关系（持续上涨·有腿）：');
  { const a = base.filter(hasLeg); const same = a.filter((o) => isNum(o.surgeStart) && Math.abs(o.surgeStart - o.legSec) < 0.05); const surgeShorter = a.filter((o) => isNum(o.surgeStart) && o.surgeStart < o.legSec - 0.05); P(`    两者相等 ${same.length} 张｜surgeStartSec 更短（腿龄含断流撑长）${surgeShorter.length} 张｜surgeStartSec 更长 ${a.filter((o) => isNum(o.surgeStart) && o.surgeStart > o.legSec + 0.05).length} 张`); }
  P('\n· 「腿龄<30s」与「surgeStartSec<30s」两种拦法的静态对比（持续上涨 260）：');
  P(rowStat('腿龄<30s（含无腿）', base.filter((o) => o.legSec < 30), base));
  P(rowStat('surgeStartSec<30s（含缺失不拦）', base.filter((o) => isNum(o.surgeStart) && o.surgeStart < 30), base));
  P(rowStat('两者任一 <30s', base.filter((o) => o.legSec < 30 || (isNum(o.surgeStart) && o.surgeStart < 30)), base));
  P(rowStat('腿龄≥30s 但 surgeStartSec<30s（腿龄被断流撑长的短腿）', base.filter((o) => o.legSec >= 30 && isNum(o.surgeStart) && o.surgeStart < 30), base));
}

// ───────────────────────── L 腿龄 × surgeStartSec 交叉（持续上涨·有腿） ─────────────────────────
if (want('L')) {
  const a = ALL.filter((o) => isSteady(o) && hasLeg(o));
  P(`\n${'━'.repeat(20)} L 腿龄 × surgeStartSec 交叉（持续上涨·有腿 ${a.length} 张；surgeStartSec 缺失 ${a.filter((o) => !isNum(o.surgeStart)).length} 张不列） ━`);
  const ce = (c) => (c.length ? `${String(c.length).padStart(3)} 张｜胜 ${f1(stat(c).winRate, 0).padStart(3)}%｜中位 ${sPct(stat(c).medRet, 0).padStart(5)}｜Σ ${f4(stat(c).pnl).padStart(9)}｜大赢 ${stat(c).bigWin} 大亏 ${stat(c).bigLoss}`.padStart(58) : '·'.padStart(58));
  P(`  ${'腿龄 ＼ 拉升时长'.padEnd(16)}${'<15s'.padStart(58)}${'15~30s'.padStart(58)}${'30~60s'.padStart(58)}${'≥60s'.padStart(58)}`);
  for (const [ln, lf] of [['<30s', (o) => o.legSec < 30], ['30~45s', (o) => o.legSec >= 30 && o.legSec < 45], ['45~90s', (o) => o.legSec >= 45 && o.legSec < 90], ['≥90s', (o) => o.legSec >= 90]]) {
    let line = `  ${ln.padEnd(16)}`;
    for (const [sn, sf] of [['<15', (o) => o.surgeStart < 15], ['15~30', (o) => o.surgeStart >= 15 && o.surgeStart < 30], ['30~60', (o) => o.surgeStart >= 30 && o.surgeStart < 60], ['≥60', (o) => o.surgeStart >= 60]]) line += ce(a.filter((o) => lf(o) && isNum(o.surgeStart) && sf(o)));
    P(line);
  }
}

// ───────────────────────── M 腿起点高度 × 腿幅（用户追加：「腿起点高度 × 腿幅 也可以看看」） ─────────────────────────
function grid2(title, a, rowKey, rowEdges, rowLbl, colKey, colEdges, colLbl) {
  P(`\n· ${title}（${a.length} 票）——行=${rowLbl}，列=${colLbl}；格内：票数｜胜率｜中位收益｜Σ PnL B｜大赢/大亏`);
  const colW = 30;
  const lblOf = (edges, i, unit) => (i === 0 ? `<${edges[1]}` : i === edges.length - 2 ? `≥${edges[i]}` : `${edges[i]}~${edges[i + 1]}`) + unit;
  P(`  ${`${rowLbl} ＼ ${colLbl}`.padEnd(20)}${Array.from({ length: colEdges.length - 1 }, (_, j) => lblOf(colEdges, j, '%').padStart(colW)).join('')}${'合计'.padStart(colW)}`);
  const inEdge = (v, edges, i) => v >= (i === 0 ? -Infinity : edges[i]) && v < (i === edges.length - 2 ? Infinity : edges[i + 1]);
  const cell = (c, full = true) => (c.length ? `${full ? c.length + '｜' : ''}${f1(stat(c).winRate, 0)}%｜${sPct(stat(c).medRet, 0)}｜${f4(stat(c).pnl)}${full ? '｜' + stat(c).bigWin + '/' + stat(c).bigLoss : ''}` : '·');
  for (let i = 0; i < rowEdges.length - 1; i++) {
    const row = a.filter((o) => isNum(o[rowKey]) && inEdge(o[rowKey], rowEdges, i));
    let line = `  ${lblOf(rowEdges, i, '%').padEnd(20)}`;
    for (let j = 0; j < colEdges.length - 1; j++) line += cell(row.filter((o) => isNum(o[colKey]) && inEdge(o[colKey], colEdges, j))).padStart(colW);
    P(line + cell(row, false).padStart(colW));
  }
  let line = `  ${'合计'.padEnd(20)}`;
  for (let j = 0; j < colEdges.length - 1; j++) line += cell(a.filter((o) => isNum(o[colKey]) && inEdge(o[colKey], colEdges, j)), false).padStart(colW);
  P(line);
}
if (want('M')) {
  const STE = ALL.filter((o) => isSteady(o) && hasLeg(o));
  const ROWS = [0, 5, 10, 15, 20, 30]; const COLS = [5, 10, 15, 20, 25, 30, 40];
  P(`\n${'━'.repeat(20)} M 腿起点高度（riseLegStartVsFirstPct，腿起点较首价涨幅）× 腿幅（riseLegAmplPct，腿自身涨幅） ━`);
  grid2('持续上涨·买点处于上涨腿（全部腿龄）', STE, 'startVsFirst', ROWS, '腿起点', 'ampl', COLS, '腿幅');
  grid2('持续上涨·只看腿龄 ≥30s（排除短腿效应）', STE.filter((o) => o.legSec >= 30), 'startVsFirst', ROWS, '腿起点', 'ampl', COLS, '腿幅');
  grid2('持续上涨·只看腿龄 <30s', STE.filter((o) => o.legSec < 30), 'startVsFirst', ROWS, '腿起点', 'ampl', COLS, '腿幅');
  grid2('全部类型·买点处于上涨腿', ALL.filter(hasLeg), 'startVsFirst', [0, 10, 20, 30], '腿起点', 'ampl', [5, 10, 15, 20, 30, 40], '腿幅');
  P('\n· 规则静态效果（持续上涨 260：命中的票不买）');
  const base = ALL.filter(isSteady); const b = stat(base);
  P(`  基线 ${b.n} 票｜Σ ${f4(b.pnl)} B｜ROI ${sPct(b.roi, 2)}｜胜率 ${f1(b.winRate, 1)}%`);
  P(`  ${'规则'.padEnd(30)}${'拦掉'.padStart(5)}${'其中胜'.padStart(6)}${'大赢'.padStart(5)}${'大亏'.padStart(5)}${'被拦Σ PnL'.padStart(12)}${'被拦中位'.padStart(10)}${'拦后ROI'.padStart(10)}${'ROI 变化'.padStart(10)}  逐窗被拦Σ(票数/其中胜)`);
  const rules = [];
  for (const h of [10, 15, 20]) for (const a of [10, 15, 20, 25]) rules.push([`起点≥+${h}% ∧ 腿幅<${a}%`, (o) => hasLeg(o) && o.startVsFirst >= h && o.ampl < a]);
  for (const h of [10, 15, 20]) for (const a of [20, 25, 30]) rules.push([`起点≥+${h}% ∧ 腿幅≥${a}%`, (o) => hasLeg(o) && o.startVsFirst >= h && o.ampl >= a]);
  for (const a of [10, 15, 20, 25]) rules.push([`腿幅<${a}%（不限起点）`, (o) => hasLeg(o) && o.ampl < a]);
  for (const h of [10, 15]) for (const a of [15, 20]) rules.push([`起点≥+${h}% ∧ 腿幅<${a}% ∧ 腿龄≥30s`, (o) => hasLeg(o) && o.startVsFirst >= h && o.ampl < a && o.legSec >= 30]);
  for (const [nm, f] of rules) {
    const hit = base.filter(f); const rest = base.filter((o) => !f(o)); const sh = stat(hit); const sr = stat(rest);
    const pw = WINS.map((w) => { const c = hit.filter((o) => o.window === w); return `${f4(stat(c).pnl)}(${c.length}/${stat(c).wins})`; });
    P(`  ${nm.padEnd(30)}${String(sh.n).padStart(5)}${String(sh.wins).padStart(6)}${String(sh.bigWin).padStart(5)}${String(sh.bigLoss).padStart(5)}${f4(sh.pnl).padStart(12)}${sPct(sh.medRet, 0).padStart(10)}${sPct(sr.roi, 2).padStart(10)}${sPct(sr.roi - b.roi, 2).padStart(10)}  ${pw.join(' ')}`);
  }
  P('\n· 收成 3×3 看整体形态（行=腿起点，列=腿幅；格内：票数｜胜率｜Σ PnL B｜大赢/大亏）');
  grid2('持续上涨·3×3', STE, 'startVsFirst', [0, 5, 15, 20], '腿起点', 'ampl', [5, 15, 25, 30], '腿幅');
  grid2('持续上涨·3×3·只看腿龄 ≥30s', STE.filter((o) => o.legSec >= 30), 'startVsFirst', [0, 5, 15, 20], '腿起点', 'ampl', [5, 15, 25, 30], '腿幅');
  P('\n· 唯一 Σ 为负的格子拆腿龄：起点≥+15% ∧ 腿幅 15~25%（持续上涨）');
  const pocket = (o) => hasLeg(o) && o.startVsFirst >= 15 && o.ampl >= 15 && o.ampl < 25;
  for (const [nm, f] of [['口袋全部', pocket], ['  其中 腿龄<30s', (o) => pocket(o) && o.legSec < 30], ['  其中 腿龄≥30s', (o) => pocket(o) && o.legSec >= 30], ['  其中 腿龄<45s', (o) => pocket(o) && o.legSec < 45], ['  其中 腿龄≥45s', (o) => pocket(o) && o.legSec >= 45]]) {
    const hit = base.filter(f); const sh = stat(hit);
    P(`  ${nm.padEnd(22)}${String(sh.n).padStart(3)} 票｜胜 ${String(sh.wins).padStart(2)}（${f1(sh.winRate, 0)}%）｜Σ ${f4(sh.pnl).padStart(9)} B｜中位 ${sPct(sh.medRet).padStart(7)}｜大赢 ${sh.bigWin}｜大亏 ${sh.bigLoss}｜逐窗 ${WINS.map((w) => { const c = hit.filter((o) => o.window === w); return `${f4(stat(c).pnl)}(${c.length})`; }).join(' ')}`);
  }
  P('  口袋逐票：');
  for (const o of [...base.filter(pocket)].sort((x, y) => x.legSec - y.legSec)) P(`    ${o.sym.padEnd(12).slice(0, 12)} ${o.addr.slice(0, 8)}…${o.addr.slice(-4)} ${o.window} 腿起点 ${sPct(o.startVsFirst, 0).padStart(5)} 腿幅 ${f1(o.ampl, 0).padStart(3)}% 腿龄 ${String(Math.round(o.legSec)).padStart(4)}s → ${sPct(o.ret, 1).padStart(7)}｜${o.exit}`);
  P('\n· 秩相关（持续上涨·有腿）：起点 / 腿幅 各自与收益；控制腿龄后（腿龄三分层内）');
  for (const k of ['startVsFirst', 'ampl']) {
    const parts = ['ALL', ...WINS].map((w) => { const aw = w === 'ALL' ? STE : STE.filter((o) => o.window === w); const r = L.spearman(aw.map((o) => o[k]), aw.map((o) => o.ret)); return `${w} ${r == null ? '—' : (r >= 0 ? '+' : '') + r.toFixed(2)}`; });
    P(`    ${k.padEnd(14)} ${parts.join('｜')}`);
  }
  for (const [nm, g] of [['腿龄<30s', STE.filter((o) => o.legSec < 30)], ['腿龄 30~60s', STE.filter((o) => o.legSec >= 30 && o.legSec < 60)], ['腿龄 60~120s', STE.filter((o) => o.legSec >= 60 && o.legSec < 120)], ['腿龄≥120s', STE.filter((o) => o.legSec >= 120)]]) {
    const r1 = L.spearman(g.map((o) => o.startVsFirst), g.map((o) => o.ret)); const r2 = L.spearman(g.map((o) => o.ampl), g.map((o) => o.ret)); const r3 = L.spearman(g.map((o) => o.startVsFirst), g.map((o) => o.ampl));
    P(`    ${nm.padEnd(12)} ${String(g.length).padStart(3)} 张｜起点~收益 ${r1 == null ? '—' : r1.toFixed(2)}｜腿幅~收益 ${r2 == null ? '—' : r2.toFixed(2)}｜起点~腿幅 ${r3 == null ? '—' : r3.toFixed(2)}`);
  }
}

// ───────────────────────── N 「高」的阈值上扫（用户：「riseLegStartVsFirstPct 10% 我直观感觉，不算高了，你试过更高阈值吗」） ─────────────────────────
if (want('N')) {
  const base = ALL.filter(isSteady); const b = stat(base);
  P(`\n${'━'.repeat(20)} N 「高」阈值上扫（持续上涨 260 票；两个基准：腿起点较首价 / 腿起点较地板价〔最低价〕） ━`);
  P(`  基线：${b.n} 票｜Σ ${f4(b.pnl)} B｜ROI ${sPct(b.roi, 2)}｜胜率 ${f1(b.winRate, 1)}%`);
  const HI = [5, 10, 15, 20, 25, 30, 35, 40];
  for (const [key, lbl] of [['startVsFirst', '腿起点较首价'], ['startVsFloor', '腿起点较地板价']]) {
    P(`\n· 基准=${lbl}（${lbl === '腿起点较首价' ? 'riseLegStartVsFirstPct' : '由 currentVsLaunchPct 与腿幅反推，非 FA 键'}）：各阈值以上共有多少票 / 结果（不限腿龄）`);
    P(`  ${'阈值'.padEnd(10)}${'票'.padStart(4)}${'占类型'.padStart(7)}${'胜'.padStart(5)}${'胜率'.padStart(7)}${'Σ PnL B'.padStart(11)}${'ROI'.padStart(9)}${'中位'.padStart(8)}${'大赢'.padStart(5)}${'大亏'.padStart(5)}  逐窗 Σ(票)`);
    for (const h of HI) {
      const c = base.filter((o) => hasLeg(o) && isNum(o[key]) && o[key] >= h); const st = stat(c);
      P(`  ${(`≥+${h}%`).padEnd(10)}${String(st.n).padStart(4)}${(st.n / b.n * 100).toFixed(0).padStart(6)}%${String(st.wins).padStart(5)}${(f1(st.winRate, 0) + '%').padStart(7)}${f4(st.pnl).padStart(11)}${sPct(st.roi, 1).padStart(9)}${sPct(st.medRet, 0).padStart(8)}${String(st.bigWin).padStart(5)}${String(st.bigLoss).padStart(5)}  ${WINS.map((w) => { const x = c.filter((o) => o.window === w); return `${f4(stat(x).pnl)}(${x.length})`; }).join(' ')}`);
    }
    for (const sCut of [30, 45, 60]) {
      P(`\n  「高 ∧ 腿龄<${sCut}s」拦掉的票（静态：这些票不买）`);
      P(`  ${'阈值'.padEnd(10)}${'拦掉'.padStart(5)}${'其中胜'.padStart(6)}${'大赢'.padStart(5)}${'大亏'.padStart(5)}${'被拦Σ PnL'.padStart(12)}${'被拦中位'.padStart(10)}${'拦后ROI'.padStart(10)}${'ROI 变化'.padStart(10)}  逐窗被拦Σ(票/胜)`);
      for (const h of HI) {
        const hit = base.filter((o) => hasLeg(o) && isNum(o[key]) && o[key] >= h && o.legSec < sCut); const rest = base.filter((o) => !(hasLeg(o) && isNum(o[key]) && o[key] >= h && o.legSec < sCut)); const sh = stat(hit); const sr = stat(rest);
        const pw = WINS.map((w) => { const c = hit.filter((o) => o.window === w); return `${f4(stat(c).pnl)}(${c.length}/${stat(c).wins})`; });
        P(`  ${(`≥+${h}%`).padEnd(10)}${String(sh.n).padStart(5)}${String(sh.wins).padStart(6)}${String(sh.bigWin).padStart(5)}${String(sh.bigLoss).padStart(5)}${f4(sh.pnl).padStart(12)}${sPct(sh.medRet, 0).padStart(10)}${sPct(sr.roi, 2).padStart(10)}${sPct(sr.roi - b.roi, 2).padStart(10)}  ${pw.join(' ')}`);
      }
    }
    P(`\n  「高」（不限腿龄）拦掉的票`);
    P(`  ${'阈值'.padEnd(10)}${'拦掉'.padStart(5)}${'其中胜'.padStart(6)}${'大赢'.padStart(5)}${'大亏'.padStart(5)}${'被拦Σ PnL'.padStart(12)}${'被拦中位'.padStart(10)}${'拦后ROI'.padStart(10)}${'ROI 变化'.padStart(10)}  逐窗被拦Σ(票/胜)`);
    for (const h of [15, 20, 25, 30, 35, 40]) {
      const f = (o) => hasLeg(o) && isNum(o[key]) && o[key] >= h; const hit = base.filter(f); const rest = base.filter((o) => !f(o)); const sh = stat(hit); const sr = stat(rest);
      const pw = WINS.map((w) => { const c = hit.filter((o) => o.window === w); return `${f4(stat(c).pnl)}(${c.length}/${stat(c).wins})`; });
      P(`  ${(`≥+${h}%`).padEnd(10)}${String(sh.n).padStart(5)}${String(sh.wins).padStart(6)}${String(sh.bigWin).padStart(5)}${String(sh.bigLoss).padStart(5)}${f4(sh.pnl).padStart(12)}${sPct(sh.medRet, 0).padStart(10)}${sPct(sr.roi, 2).padStart(10)}${sPct(sr.roi - b.roi, 2).padStart(10)}  ${pw.join(' ')}`);
    }
    // 短腿内部按起点高度分档：高阈值能不能把短腿里的亏家再切出来
    for (const sCut of [30, 45]) {
      P(`\n  腿龄<${sCut}s 的票内部，按${lbl}分档（看「高」在短腿里还分不分得出好坏）：`);
      const ed = key === 'startVsFirst' ? [-Infinity, 5, 10, 15, 20, 30, Infinity] : [-Infinity, 10, 20, 30, 40, Infinity];
      P(`  ${'档'.padEnd(16)}${'票'.padStart(4)}${'胜'.padStart(5)}${'胜率'.padStart(7)}${'Σ PnL B'.padStart(11)}${'中位'.padStart(8)}${'大赢'.padStart(5)}${'大亏'.padStart(5)}`);
      for (let i = 0; i < ed.length - 1; i++) {
        const c = base.filter((o) => hasLeg(o) && o.legSec < sCut && isNum(o[key]) && o[key] >= ed[i] && o[key] < ed[i + 1]); const st = stat(c);
        if (!st.n) continue;
        P(`  ${(i === 0 ? `<${ed[1]}%` : ed[i + 1] === Infinity ? `≥${ed[i]}%` : `${ed[i]}~${ed[i + 1]}%`).padEnd(16)}${String(st.n).padStart(4)}${String(st.wins).padStart(5)}${(f1(st.winRate, 0) + '%').padStart(7)}${f4(st.pnl).padStart(11)}${sPct(st.medRet, 0).padStart(8)}${String(st.bigWin).padStart(5)}${String(st.bigLoss).padStart(5)}`);
      }
    }
    P('');
  }
  P('· 对照：不带「高」条件，只按腿龄拦（同样格式）');
  P(`  ${'规则'.padEnd(10)}${'拦掉'.padStart(5)}${'其中胜'.padStart(6)}${'大赢'.padStart(5)}${'大亏'.padStart(5)}${'被拦Σ PnL'.padStart(12)}${'被拦中位'.padStart(10)}${'拦后ROI'.padStart(10)}${'ROI 变化'.padStart(10)}  逐窗被拦Σ(票/胜)`);
  for (const sCut of [30, 35, 45, 60]) {
    const hit = base.filter((o) => o.legSec < sCut); const rest = base.filter((o) => !(o.legSec < sCut)); const sh = stat(hit); const sr = stat(rest);
    P(`  ${(`腿龄<${sCut}s`).padEnd(10)}${String(sh.n).padStart(5)}${String(sh.wins).padStart(6)}${String(sh.bigWin).padStart(5)}${String(sh.bigLoss).padStart(5)}${f4(sh.pnl).padStart(12)}${sPct(sh.medRet, 0).padStart(10)}${sPct(sr.roi, 2).padStart(10)}${sPct(sr.roi - b.roi, 2).padStart(10)}  ${WINS.map((w) => { const c = hit.filter((o) => o.window === w); return `${f4(stat(c).pnl)}(${c.length}/${stat(c).wins})`; }).join(' ')}`);
  }
}

const OUT = path.join(D, 'out-tallshort.txt');
fs.writeFileSync(OUT, lines.join('\n'));
console.log(`\n已写 ${OUT}`);
