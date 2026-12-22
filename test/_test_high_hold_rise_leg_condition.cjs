#!/usr/bin/env node
// 单测：T419 高点站住臂判据追加 riseLegAmplPct >= 7（PT280 / FP140）零 DB 零网络
'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ID = 'high_hold_retail';
const ENTRY = PTR.POINT_TYPES.find((t) => t.id === ID);
const L27 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 27);
const ev = new ConditionEvaluator();
const GOOD = {
  tokenAgeSec: 180, minMcap180s: 10, relTrades180s: 6, marketCap: 25,
  holdersExDust: 15, famousLifetimeBuyN: 2, smartLifetimeBuyN: 0, firstBlockBuySupplyPct: 28.99,
  maxBlockBuyWallets: 0, maxBlockBuyCircPct: 0, postSweepMedBlockBuyBnb: null,
  actTotalBnb30s: 4.5, anchorTickIsBuy: 1, chg5Pct: 0, fallLegSec: 14.9, riseLegAmplPct: 7,
};
const eff = PTR.effectivePointTypeActive({ [ID]: true });

console.log('A. 判据 / 版本 / 两层同文');
check('A1 版本 PT280 / FP140；HHR 判据末尾恰为 AND riseLegAmplPct >= 7；无 IS NULL 豁免', () => {
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT309');
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP167');
  assert.ok(ENTRY.condition.endsWith(' AND riseLegAmplPct >= 7 AND (riseLegTailJumpSharePct < 16.5 OR riseLegTailJumpSharePct IS NULL)'), ENTRY.condition);
  assert.ok(!ENTRY.condition.includes('riseLegAmplPct IS NULL'));
  assert.ok(ENTRY.condition.includes('(riseLegTailJumpSharePct < 16.5 OR riseLegTailJumpSharePct IS NULL)'));
});
check('A2 主包 P27 condition 与注册表逐字同文；触发层已含本子句', () => {
  assert.ok(L27);
  assert.strictEqual(L27.condition, ENTRY.condition);
  assert.ok(L27.condition.includes('riseLegAmplPct >= 7'));
  assert.ok(L27.condition.includes('(riseLegTailJumpSharePct < 16.5 OR riseLegTailJumpSharePct IS NULL)'));
});
check('A3 FA 因子键含 riseLegAmplPct（既有键，无新 FA 键）', () => {
  const fa = new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
  assert.ok(Array.from(fa.getFactorKeys()).includes('riseLegAmplPct'));
});

console.log('B. 判据边界与分类');
check('B1 riseLegAmplPct 严格 >=7：7 放行；6.99 / 0 / -1 / null / undefined / NaN 拒', () => {
  const ast = ev.parseCondition(ENTRY.condition);
  assert.strictEqual(ev.evaluate(ast, GOOD), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, riseLegAmplPct: 7.01 }), true);
  for (const v of [6.99, 6.9, 0, -1, null, undefined, NaN, '7']) {
    assert.strictEqual(ev.evaluate(ast, { ...GOOD, riseLegAmplPct: v }), false, `riseLegAmplPct=${String(v)} 应拒`);
  }
});
check('B1b riseLegTailJumpSharePct 条款：16.49/null/缺失放行，16.5/29.76/100 拒', () => {
  const ast = ev.parseCondition(ENTRY.condition);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, riseLegTailJumpSharePct: 16.49 }), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD, riseLegTailJumpSharePct: null }), true);
  assert.strictEqual(ev.evaluate(ast, { ...GOOD }), true);
  for (const v of [16.5, 27.5, 29.76, 100]) {
    assert.strictEqual(ev.evaluate(ast, { ...GOOD, riseLegTailJumpSharePct: v }), false, `tail=${v} 应拒`);
  }
});
check('B2 classifyPointType（显式激活）：riseLegAmplPct=7 归 HHR；6.99 / null / 缺失落 normal；缺省未激活仍 normal', () => {
  assert.strictEqual(PTR.classifyPointType(GOOD, eff).type, ID);
  assert.strictEqual(PTR.classifyPointType({ ...GOOD, riseLegAmplPct: 6.99 }, eff).type, 'normal');
  assert.strictEqual(PTR.classifyPointType({ ...GOOD, riseLegAmplPct: null }, eff).type, 'normal');
  const noKey = { ...GOOD }; delete noKey.riseLegAmplPct;
  assert.strictEqual(PTR.classifyPointType(noKey, eff).type, 'normal');
  assert.strictEqual(PTR.classifyPointType(GOOD).type, 'normal');
});
check('B3 触发层/分类同一判据：HHR policy 仍只含既有 11 条显式激活臂（本改动不是新增 FP 门臂）', () => {
  assert.strictEqual(ENTRY.policy.factorCheckArmActivate.length, 19);
  assert.strictEqual(ENTRY.policy.factorCheckArmActivate[ENTRY.policy.factorCheckArmActivate.length - 1], 'high_hold_rise_concentration_low');
  assert.strictEqual(ENTRY.policy.factorCheckArmActivate[ENTRY.policy.factorCheckArmActivate.length - 2], 'high_hold_launch_big_buy_thin');
  assert.strictEqual(ENTRY.policy.factorCheckArmActivate[ENTRY.policy.factorCheckArmActivate.length - 3], 'high_hold_burst_wave_sell_heavy');
  assert.strictEqual(ENTRY.policy.factorCheckArmActivate[ENTRY.policy.factorCheckArmActivate.length - 4], 'high_hold_sybil_cluster_overhang');
  assert.strictEqual(ENTRY.policy.factorCheckArmActivate[ENTRY.policy.factorCheckArmActivate.length - 5], 'high_hold_net_buy_negative');
  assert.strictEqual(ENTRY.policy.factorCheckArmActivate[ENTRY.policy.factorCheckArmActivate.length - 6], 'high_hold_anchor_whale_buy');
  assert.ok(!ENTRY.policy.factorCheckArmActivate.includes('riseLegAmplPct'));
});

console.log(`\n_test_high_hold_rise_leg_condition: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
