/* 零 DB 零网络：analyze-windows.evaluateMaskFast 与 evaluateMask 逐位一致 */
'use strict';
const path = require('path');
const assert = require('assert');
process.exitCode = 1;
const analyze = require(path.join(__dirname, '..', 'plugins/strategy-loop/scripts/analyze-windows.cjs'));

function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

let failed = 0;
function check(name, fn) { try { fn(); console.log(`ok - ${name}`); } catch (e) { failed++; console.error(`FAIL - ${name}: ${e.stack || e.message}`); } }

check('evaluateMaskFast 与 evaluateMask 全字段 deepStrictEqual（随机多窗/缺值/t1t2/近期窗）', () => {
  const rnd = rng(20261224);
  const windows = ['w0', 'w1', 'w2', 'w3', 'w4', 'wp'];
  const rounds = [];
  for (let i = 0; i < 80; i++) {
    const pnl = +((rnd() - 0.55) * 2).toFixed(4);
    const cost = +(0.1 + rnd() * 0.5).toFixed(4);
    const f = {
      a: rnd() < 0.12 ? null : +(rnd() * 100).toFixed(2),
      b: rnd() < 0.87 ? +(rnd() * 10).toFixed(3) : undefined,
      c: Math.floor(rnd() * 4),
      d: +(rnd() * 5).toFixed(2),
    };
    rounds.push({
      signalId: `s${i}`, token: `t${i % 17}`, windowKey: windows[i % windows.length],
      ordinal: 1 + (i % 3), pnl, cost, roiPct: rnd() < 0.15 ? undefined : +(pnl / cost * 100 + (rnd() - 0.5) * 8).toFixed(3),
      factors: f,
    });
  }
  // 加一个 roiPct 为 null 与 pnl=0 边界
  rounds.push({ signalId: 's80', token: 'tx', windowKey: 'w0', ordinal: 2, pnl: 0, cost: 0.2, roiPct: null, factors: { a: 3, b: 2, c: 1, d: 4 } });
  const opts = { recentWindowKeys: ['w0', 'wp'] };
  const sortedByPnl = [...rounds].sort((a, b) => b.pnl - a.pnl);
  const top5Ids = new Set(sortedByPnl.slice(0, 5).map((r) => r.signalId));
  const bigWinnerIds = new Set(rounds.filter((r) => r.roiPct >= 100).map((r) => r.signalId));
  const base = analyze.computeStats(rounds);
  const ctx = analyze.prepareMaskContext(rounds, opts, top5Ids, bigWinnerIds);
  assert.deepStrictEqual(ctx.baseStats, base);
  let compared = 0;
  for (const key of Object.keys(rounds[0].factors)) {
    const vals = rounds.map((r) => (r.factors ? r.factors[key] : undefined));
    const uniq = [...new Set(vals.filter((v) => typeof v === 'number' && Number.isFinite(v)))];
    for (const side of ['low', 'high']) {
      for (const t of uniq) {
        const slow = analyze.evaluateMask(rounds, key, side, t, base, top5Ids, bigWinnerIds, opts);
        const fast = analyze.evaluateMaskFast(ctx, vals, key, side, t);
        assert.deepStrictEqual(fast, slow, `mismatch ${key} ${side} ${t}`);
        compared++;
      }
    }
  }
  assert.ok(compared > 50);
});

check('scanType 仍输出完整 factorSummaries/candidates（含近期窗口口径）', () => {
  const rnd = rng(7);
  const res = analyze.scanType(Array.from({ length: 30 }, (_, i) => {
    const pnl = +((rnd() - 0.5) * 2).toFixed(3);
    const cost = 0.2;
    return { signalId: `s${i}`, windowKey: i < 15 ? 'w0' : 'w1', ordinal: 1 + (i % 2), pnl, cost, roiPct: +(pnl / cost * 100).toFixed(2), factors: { f1: i, f2: rnd() * 10, f3: i % 3 } };
  }), { minTypeRounds: 10, recentWindowKeys: ['w0'], permutations: 5, permutationTopN: 2 });
  assert.ok(res && Array.isArray(res.factorSummaries));
  assert.deepStrictEqual(res.recentWindowKeys, ['w0']);
  assert.ok(res.factorSummaries.some((f) => f.key === 'f1'));
});

console.log(`\n_test_strategy_loop_analysis_fast: ${failed ? failed + ' FAILED' : 'all passed'}`);
if (!failed) process.exitCode = 0;
