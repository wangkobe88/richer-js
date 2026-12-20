#!/usr/bin/env node
'use strict';
/**
 * 每日策略闭环：对照臂 vs 实验臂五窗结果对比（读 analyze-windows.cjs 产出的 JSON）。
 *
 * 用法：
 *   node compare-ab.cjs --control control.json --treatment treatment.json [--integrity integrity.json] [--out ab.json]
 * integrity.json 形状：{errorCount, writeFailCount, gateExceptionCount, buySignalUnmatched}
 */
const fs = require('fs');
const path = require('path');

function load(file) { return JSON.parse(fs.readFileSync(path.resolve(file), 'utf8')); }
function num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : 0; }

function compare(control, treatment, integrity) {
  const c = control.baseline || control;
  const t = treatment.baseline || treatment;
  const co = c.overall;
  const to = t.overall;
  const cw = new Map((c.perWindow || []).map((w) => [w.key, w]));
  const tw = new Map((t.perWindow || []).map((w) => [w.key, w]));
  const keys = [...new Set([...cw.keys(), ...tw.keys()])];
  const windows = keys.map((key) => {
    const a = cw.get(key) || {};
    const b = tw.get(key) || {};
    return {
      key,
      control: { n: num(a.n), winRatePct: num(a.winRatePct), roiPct: num(a.roiPct), pnlBnb: num(a.pnlBnb) },
      treatment: { n: num(b.n), winRatePct: num(b.winRatePct), roiPct: num(b.roiPct), pnlBnb: num(b.pnlBnb) },
      deltaRoiPt: +(num(b.roiPct) - num(a.roiPct)).toFixed(2),
      deltaWinRatePt: +(num(b.winRatePct) - num(a.winRatePct)).toFixed(2),
    };
  });
  const improvedWindows = windows.filter((w) => w.deltaRoiPt > 0).length;
  const maxWindowRoiDropPt = windows.reduce((mx, w) => Math.max(mx, num(w.control.roiPct) - num(w.treatment.roiPct)), 0);
  const cTop5 = (c.concentration && c.concentration.top5) || [];
  const treatmentTokens = new Set(t.tradedTokens || []);
  const cBigWinners = c.bigWinnerTokens || [];
  const top5MissList = cTop5.filter((r) => !treatmentTokens.has(r.token));
  const bigWinnerMissList = cBigWinners.filter((tok) => !treatmentTokens.has(tok));
  const volumeDropPct = co.n > 0 ? +(((co.n - to.n) / co.n) * 100).toFixed(2) : 0;
  const out = {
    performed: true,
    control: {
      n: co.n, wins: co.wins, winRatePct: co.winRatePct, roiPct: co.roiPct, pnlBnb: co.pnlBnb, costBnb: co.costBnb,
    },
    treatment: {
      n: to.n, wins: to.wins, winRatePct: to.winRatePct, roiPct: to.roiPct, pnlBnb: to.pnlBnb, costBnb: to.costBnb,
    },
    overall: {
      deltaRoiPt: +(num(to.roiPct) - num(co.roiPct)).toFixed(2),
      deltaWinRatePt: +(num(to.winRatePct) - num(co.winRatePct)).toFixed(2),
      deltaPnlBnb: +(num(to.pnlBnb) - num(co.pnlBnb)).toFixed(6),
      controlRoiPct: co.roiPct,
      treatmentRoiPct: to.roiPct,
      controlWinRatePct: co.winRatePct,
      treatmentWinRatePct: to.winRatePct,
      volumeDropPct,
    },
    windows,
    improvedWindows,
    maxWindowRoiDropPt: +maxWindowRoiDropPt.toFixed(2),
    top5Miss: top5MissList.length,
    top5MissList,
    bigWinnerMiss: bigWinnerMissList.length,
    bigWinnerMissList,
    // 本科目没有独立毕业事件字段；把 ROI>=100% 的大赢家误伤作为保守代理，需在 A/B 报告里人工核对毕业票
    graduationMiss: bigWinnerMissList.length,
    graduationMissProxy: true,
    integrity: integrity || { errorCount: null, writeFailCount: null, gateExceptionCount: null, buySignalUnmatched: null },
    notes: [
      'top5Miss / bigWinnerMiss 由对照臂 top5 / ROI≥100% 票是否出现在实验臂已交易票集合计算。',
      'graduationMiss 暂用 bigWinnerMiss 代理；如能从日志/卖腿确认毕业回合误伤，应覆盖为真实值。',
      '静态候选与 summary 扫描只作方向，A/B 结果以本文件与完整性检查为准。',
    ],
  };
  return out;
}

function main() {
  const argv = process.argv.slice(2);
  const arg = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  if (argv.includes('--help') || argv.includes('-h') || !arg('--control') || !arg('--treatment')) {
    console.log('用法：node compare-ab.cjs --control control.json --treatment treatment.json [--integrity integrity.json] [--out ab.json]');
    return;
  }
  const control = load(arg('--control'));
  const treatment = load(arg('--treatment'));
  const integrity = arg('--integrity') ? load(arg('--integrity')) : null;
  const out = compare(control, treatment, integrity);
  const json = JSON.stringify(out, null, 2);
  if (arg('--out')) {
    const abs = path.resolve(arg('--out'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, json + '\n');
    console.log(`AB_OK ${abs}`);
  } else {
    console.log(json);
  }
  console.log(`AB control(${out.control.n}/${out.control.winRatePct}%/${out.control.roiPct}%) -> treatment(${out.treatment.n}/${out.treatment.winRatePct}%/${out.treatment.roiPct}%) deltaRoiPt=${out.overall.deltaRoiPt} improvedWindows=${out.improvedWindows}/${out.windows.length} top5Miss=${out.top5Miss} bigWinnerMiss=${out.bigWinnerMiss}`);
}

module.exports = { compare };

if (require.main === module) {
  try { main(); } catch (e) { console.error('FATAL ' + (e.stack || e.message)); process.exit(1); }
}
