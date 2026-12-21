#!/usr/bin/env node
'use strict';
// 零 DB 零网络单测：strategy-loop 插件纯函数（窗口计划 / 状态 / 自动决策 / A-B 对比 / 静态分析）
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const P = path.join(__dirname, '..', 'plugins', 'strategy-loop', 'scripts');
const { computeWindowPlan } = require(path.join(P, 'plan-windows.cjs'));
const { initState, setPath, loadJson } = require(path.join(P, 'run-state.cjs'));
const { evaluateProposal } = require(path.join(P, 'decide.cjs'));
const { compare } = require(path.join(P, 'compare-ab.cjs'));
const analyze = require(path.join(P, 'analyze-windows.cjs'));

let failed = 0;
function check(name, fn) {
  try { fn(); console.log(`ok - ${name}`); }
  catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); }
}

check('windows: 5x48h 连续、w0 最新、w4 最早', () => {
  const anchor = Date.parse('2026-12-20T12:00:00Z');
  const plan = computeWindowPlan({ anchorMs: anchor, count: 5, hours: 48 });
  assert.strictEqual(plan.windows.length, 5);
  assert.strictEqual(plan.windows[0].key, 'w0');
  assert.strictEqual(plan.windows[0].end, '2026-12-20T12:00:00Z');
  assert.strictEqual(plan.windows[0].start, '2026-12-18T12:00:00Z');
  assert.strictEqual(plan.windows[4].end, plan.windows[3].start);
  assert.strictEqual(plan.windows[4].start, '2026-12-10T12:00:00Z');
  assert.strictEqual(plan.totalDays, 10);
});

check('state: init / set 嵌套键 / 原子写', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'loop-state-'));
  const plan = computeWindowPlan({ anchorMs: Date.parse('2026-12-20T12:00:00Z'), count: 5, hours: 48 });
  const r = initState({ runId: 'loop-test', mode: 'interactive', plan, baseDir: tmp });
  assert.strictEqual(r.reused, false);
  const st = loadJson(r.file);
  assert.strictEqual(st.windows.length, 5);
  setPath(st, 'baseline.expIds.w0', 'abc');
  assert.strictEqual(st.baseline.expIds.w0, 'abc');
  const again = initState({ runId: 'loop-test', mode: 'interactive', plan, baseDir: tmp });
  assert.strictEqual(again.reused, true);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const goodProposal = () => ({
  type: 'gate_arm',
  mechanism: '臭名钱包在开盘抢筹后砸出，后续缺少真实买盘承接，追进去容易接盘亏损。',
  ab: {
    performed: true,
    overall: { deltaRoiPt: 2.5, deltaWinRatePt: 1.2, treatmentRoiPct: 18.2, volumeDropPct: 10 },
    windows: [
      { key: 'w0', control: { roiPct: -7 }, treatment: { roiPct: -5 } },
      { key: 'w1', control: { roiPct: 6 }, treatment: { roiPct: 8 } },
      { key: 'w2', control: { roiPct: 26 }, treatment: { roiPct: 27 } },
      { key: 'w3', control: { roiPct: 17 }, treatment: { roiPct: 18 } },
      { key: 'w4', control: { roiPct: 31 }, treatment: { roiPct: 32 } },
    ],
    top5Miss: 0,
    graduationMiss: 0,
    integrity: { errorCount: 0, writeFailCount: 0, gateExceptionCount: 0, buySignalUnmatched: 0 },
  },
});

check('decide: 全过 -> land', () => {
  const r = evaluateProposal(goodProposal(), { allowedTypes: ['gate_arm'], minDeltaRoiPt: 1, minTreatmentRoiPct: 15, minWindowsImproved: 4, maxWindowRoiDropPt: 3, maxTop5Miss: 0, maxGraduationMiss: 0, requireIntegrityZeros: true, maxVolumeDropPct: 50, requireMechanism: true });
  assert.strictEqual(r.decision, 'land');
});

check('decide: integrity 非零 -> reject', () => {
  const p = goodProposal();
  p.ab.integrity.errorCount = 1;
  const r = evaluateProposal(p, { allowedTypes: ['gate_arm'], minDeltaRoiPt: 1, minTreatmentRoiPct: 15, minWindowsImproved: 4, maxWindowRoiDropPt: 3, maxTop5Miss: 0, maxGraduationMiss: 0, requireIntegrityZeros: true, maxVolumeDropPct: 50, requireMechanism: true });
  assert.strictEqual(r.decision, 'reject');
});

check('decide: 未 A/B -> hold_for_user；新代码类型默认不自动落', () => {
  const p = goodProposal();
  p.ab.performed = false;
  assert.strictEqual(evaluateProposal(p, {}).decision, 'hold_for_user');
  const q = goodProposal();
  q.type = 'new_factor_code';
  assert.strictEqual(evaluateProposal(q, { allowedTypes: ['gate_arm'] }).decision, 'hold_for_user');
});

check('decide: top5 误伤 -> hold_for_user；ΔROI 负 -> reject', () => {
  const p = goodProposal();
  p.ab.top5Miss = 1;
  assert.strictEqual(evaluateProposal(p, { allowedTypes: ['gate_arm'], minDeltaRoiPt: 1, minTreatmentRoiPct: 15, minWindowsImproved: 4, maxWindowRoiDropPt: 3, maxTop5Miss: 0, maxGraduationMiss: 0, requireIntegrityZeros: true, maxVolumeDropPct: 50, requireMechanism: true }).decision, 'hold_for_user');
  const q = goodProposal();
  q.ab.overall.deltaRoiPt = -0.5;
  // 近窗核心优先（decide.cjs 现行口径）：w0/w1 近期窗口 ΔROI 为负 → reject
  q.ab.windows[0] = { key: 'w0', control: { roiPct: -7 }, treatment: { roiPct: -9 } };
  q.ab.windows[1] = { key: 'w1', control: { roiPct: 6 }, treatment: { roiPct: 4 } };
  assert.strictEqual(evaluateProposal(q, { allowedTypes: ['gate_arm'], minDeltaRoiPt: 1, minTreatmentRoiPct: 15, minWindowsImproved: 4, maxWindowRoiDropPt: 3, maxTop5Miss: 0, maxGraduationMiss: 0, requireIntegrityZeros: true, maxVolumeDropPct: 50, requireMechanism: true }).decision, 'reject');
});

check('compare-ab: ROI/胜率/缩量/误伤与完整性', () => {
  const ctl = { baseline: {
    overall: { n: 10, wins: 4, winRatePct: 40, roiPct: 10, pnlBnb: 2, costBnb: 20 },
    perWindow: [{ key: 'w0', n: 10, winRatePct: 40, roiPct: 10, pnlBnb: 2 }],
    concentration: { top5: [{ token: 'A' }, { token: 'B' }, { token: 'C' }, { token: 'D' }, { token: 'E' }] },
    tradedTokens: ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'],
    bigWinnerTokens: ['A'],
  } };
  const trt = { baseline: {
    overall: { n: 8, wins: 3, winRatePct: 37.5, roiPct: 15, pnlBnb: 2.4, costBnb: 16 },
    perWindow: [{ key: 'w0', n: 8, winRatePct: 37.5, roiPct: 15, pnlBnb: 2.4 }],
    tradedTokens: ['B', 'C', 'D', 'E', 'F', 'G', 'H', 'I'],
  } };
  const r = compare(ctl, trt, { errorCount: 0, writeFailCount: 0, gateExceptionCount: 0, buySignalUnmatched: 0 });
  assert.strictEqual(r.overall.deltaRoiPt, 5);
  assert.strictEqual(r.overall.volumeDropPct, 20);
  assert.strictEqual(r.top5Miss, 1);
  assert.strictEqual(r.bigWinnerMiss, 1);
  assert.strictEqual(r.improvedWindows, 1);
});

check('analyze: computeStats 与 weakPointTypes', () => {
  const rounds = [
    { windowKey: 'w0', type: 'A', pnl: 1, cost: 0.2, roiPct: 500, signalId: 's1', factors: { x: 1 } },
    { windowKey: 'w0', type: 'A', pnl: -0.2, cost: 0.2, roiPct: -100, signalId: 's2', factors: { x: 5 } },
  ];
  const s = analyze.computeStats(rounds);
  assert.strictEqual(s.n, 2);
  assert.strictEqual(s.wins, 1);
  assert.strictEqual(s.winRatePct, 50);
  assert.strictEqual(s.roiPct, 200);
  const sum = analyze.summarizeRounds(rounds, [{ key: 'w0', start: 's', end: 'e' }], { weakPointType: { minRounds: 2, roiPctBelow: 15, winRateBelow: 30 } });
  assert.strictEqual(sum.phase, undefined);
  // 两回合平均 ROI 高但胜负率 50%；用 2 回合的弱类型测试用另一组
  const bad = [
    { windowKey: 'w0', type: 'B', pnl: -0.1, cost: 0.2, roiPct: -50, signalId: 'b1', factors: { x: 1 } },
    { windowKey: 'w0', type: 'B', pnl: -0.1, cost: 0.2, roiPct: -50, signalId: 'b2', factors: { x: 2 } },
  ];
  const sum2 = analyze.summarizeRounds(bad, [{ key: 'w0', start: 's', end: 'e' }], { weakPointType: { minRounds: 2, roiPctBelow: 15, winRateBelow: 30 } });
  assert.strictEqual(sum2.weakPointTypes.length, 1);
  assert.strictEqual(sum2.weakPointTypes[0].type, 'B');
});

check('analyze: 因子扫描能找出亏损单侧区间', () => {
  const rounds = [];
  for (let i = 0; i < 20; i++) {
    const bad = i < 8;
    rounds.push({
      windowKey: i % 2 ? 'w0' : 'w1',
      type: 'T',
      token: `t${i}`,
      signalId: `s${i}`,
      ordinal: 1,
      pnl: bad ? -0.1 : 0.15,
      cost: 0.2,
      roiPct: bad ? -50 : 75,
      factors: { goodKey: bad ? 90 + i : i + 1, noise: i },
    });
  }
  const r = analyze.scanType(rounds, { minTypeRounds: 5, minDropRounds: 4, minKeepRounds: 4, maxCandidatesPerType: 5, permutations: 20, permutationTopN: 2, seed: 1 });
  assert(r && r.candidates.length > 0);
  const c = r.candidates.find((x) => x.key === 'goodKey' && x.side === 'high');
  assert(c, '应找到 goodKey 高侧区间');
  assert(c.drop.pnlBnb < 0 && c.keep.roiPct > 0 && c.deltaRoiPt > 0);
});

console.log(failed ? `\nFAILED ${failed}` : '\nALL PASS');
process.exit(failed ? 1 : 0);
