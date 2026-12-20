#!/usr/bin/env node
'use strict';
// G-P-20261220-4：high_hold_peak_dry 阈值 8→5（FP144 / PT284）零 DB 零网络单测
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('  ✓', name); } catch (e) { fail++; console.error('  ✗', name, '→', e.message); } }
const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
check('A1 版本 FP144 / PT284；常量 5；HHR policy 仍激活本臂', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP144');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT284');
  assert.strictEqual(FP.HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT, 5);
  const hhr = PTR.POINT_TYPES.find((t) => t.id === 'high_hold_retail');
  assert.ok(hhr.policy.factorCheckArmActivate.includes('high_hold_peak_dry'));
});
check('A2 真值表：5 命中；5.01 / (5,8] 豁免；ath/relTrades 门槛不变；fail-open', () => {
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 5, athVsLaunchPct: 100, relTrades60s: 25 }).hit, true);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 5.01, athVsLaunchPct: 100, relTrades60s: 25 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 7.5, athVsLaunchPct: 150, relTrades60s: 10 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 4.99, athVsLaunchPct: 100, relTrades60s: 25 }).hit, true);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 5, athVsLaunchPct: 99.99, relTrades60s: 25 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 5, athVsLaunchPct: 100, relTrades60s: 26 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({}).hit, false);
});
check('A3 真 policy 门层：postPeakLiqPct=6 在 (5,8] 豁免放行；=4 拒；门行 line 写 <=5%', () => {
  const hhr = PTR.POINT_TYPES.find((t) => t.id === 'high_hold_retail').policy;
  const opts = { armAllow: hhr.factorCheckArmActivate, armExempt: hhr.factorCheckArmExempt };
  const r6 = FP.evaluateFactorPreBuy(clean(), { ...opts, trendFactors: { postPeakLiqPct: 6, athVsLaunchPct: 150, relTrades60s: 10 } });
  assert.deepStrictEqual([r6.pass, r6.reason], [true, null]);
  const r4 = FP.evaluateFactorPreBuy(clean(), { ...opts, trendFactors: { postPeakLiqPct: 4, athVsLaunchPct: 150, relTrades60s: 10 } });
  assert.deepStrictEqual([r4.pass, r4.reason], [false, 'high_hold_peak_dry']);
  const row = r4.gates.find((g) => g.id === 'high_hold_peak_dry');
  assert.deepStrictEqual([row.hit, row.activated, row.blocked, row.category], [true, true, true, 'entry']);
  assert.ok(row.line.includes('postPeakLiqPct<=5%'), row.line);
});
console.log(`\n_test_gp4_peak_dry_threshold: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
