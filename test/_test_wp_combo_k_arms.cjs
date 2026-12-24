'use strict';
// Combo K (FP180/PT328) 四新臂 + HHR/EPR 阈值收紧 + rhythm/low_pit 移除 post_peak：零 DB 零网络单测
const assert = require('assert');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
let fail = 0;
function check(n, fn) { try { fn(); console.log('  ✓ ' + n); } catch (e) { fail++; console.error('  ✗ ' + n + ' → ' + e.message); } }
const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2 }], buyDerived: {}, cheatDerived: {} });
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const via = (allow, tf) => FP.evaluateFactorPreBuy(clean(), { armAllow: allow, trendFactors: tf, pruneInactiveArms: true });

console.log('A. 四新臂原子真值表');
check('confirm_age_stale: tokenAgeSec>=8', () => {
  assert.strictEqual(FP.armConfirmAgeStale({ tokenAgeSec: 8 }).hit, true);
  assert.strictEqual(FP.armConfirmAgeStale({ tokenAgeSec: 7.99 }).hit, false);
  assert.strictEqual(FP.armConfirmAgeStale({}).hit, false);
  assert.strictEqual(FP.armConfirmAgeStale(null).hit, false);
  assert.ok(pol('mm_early_confirm').factorCheckArmActivate.includes('confirm_age_stale'));
  const r = via(pol('mm_early_confirm').factorCheckArmActivate, { tokenAgeSec: 8 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, 'confirm_age_stale');
});
check('epr_rebound_chase_5s_high: chg5Pct>=20', () => {
  assert.strictEqual(FP.armEprReboundChase5sHigh({ chg5Pct: 20 }).hit, true);
  assert.strictEqual(FP.armEprReboundChase5sHigh({ chg5Pct: 19.99 }).hit, false);
  assert.strictEqual(FP.armEprReboundChase5sHigh({}).hit, false);
  assert.ok(pol('early_pullback_hold_refined').factorCheckArmActivate.includes('epr_rebound_chase_5s_high'));
  const r = via(pol('early_pullback_hold_refined').factorCheckArmActivate, { chg5Pct: 20 });
  assert.strictEqual(r.reason, 'epr_rebound_chase_5s_high');
});
check('mm_late_shape_broken: mmShapeBrokenStrictSec>=5', () => {
  assert.strictEqual(FP.armMmLateShapeBroken({ mmShapeBrokenStrictSec: 5 }).hit, true);
  assert.strictEqual(FP.armMmLateShapeBroken({ mmShapeBrokenStrictSec: 4.99 }).hit, false);
  assert.strictEqual(FP.armMmLateShapeBroken({}).hit, false);
  assert.ok(pol('market_maker_late_pit').factorCheckArmActivate.includes('mm_late_shape_broken'));
  const r = via(pol('market_maker_late_pit').factorCheckArmActivate, { mmShapeBrokenStrictSec: 5 });
  assert.strictEqual(r.reason, 'mm_late_shape_broken');
});
check('mm_late_no_pit_drop: maxBlockDropPct<=5', () => {
  assert.strictEqual(FP.armMmLateNoPitDrop({ maxBlockDropPct: 5 }).hit, true);
  assert.strictEqual(FP.armMmLateNoPitDrop({ maxBlockDropPct: 5.01 }).hit, false);
  assert.strictEqual(FP.armMmLateNoPitDrop({}).hit, false);
  assert.ok(pol('market_maker_late_pit').factorCheckArmActivate.includes('mm_late_no_pit_drop'));
  const r = via(pol('market_maker_late_pit').factorCheckArmActivate, { maxBlockDropPct: 5 });
  assert.strictEqual(r.reason, 'mm_late_no_pit_drop');
});

console.log('B. 阈值收紧与 policy 清理');
check('HHR high_hold_net_buy_negative <=15', () => {
  assert.strictEqual(FP.HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT, 15);
  assert.strictEqual(FP.armHighHoldNetBuyNegative({ tradesNetBuyRatioLongWin: 15 }).hit, true);
  assert.strictEqual(FP.armHighHoldNetBuyNegative({ tradesNetBuyRatioLongWin: 15.01 }).hit, false);
  assert.ok(pol('high_hold_retail').factorCheckArmActivate.includes('high_hold_net_buy_negative'));
});
check('EPR epr_abs_max_block_buy_wallets_low <=5', () => {
  assert.strictEqual(FP.EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX, 5);
  assert.strictEqual(FP.armEprAbsMaxBlockBuyWalletsLow({ maxBlockBuyWallets: 5 }).hit, true);
  assert.strictEqual(FP.armEprAbsMaxBlockBuyWalletsLow({ maxBlockBuyWallets: 5.01 }).hit, false);
  assert.ok(pol('epr_absorption').factorCheckArmActivate.includes('epr_abs_max_block_buy_wallets_low'));
});
check('rhythm/low_pit 移除 post_peak，late_pit 保留', () => {
  assert.ok(!pol('market_maker_rhythm_pit').factorCheckArmActivate.includes('mm_post_peak_small_buy_dominant'));
  assert.ok(!pol('market_maker_low_pit').factorCheckArmActivate.includes('mm_post_peak_small_buy_dominant'));
  assert.ok(pol('market_maker_late_pit').factorCheckArmActivate.includes('mm_post_peak_small_buy_dominant'));
});
check('门层行/激活顺序确定性', () => {
  const r = FP.evaluateFactorPreBuy(clean(), {});
  assert.strictEqual(r.gates.length, Object.keys(FP.GATE_ARM_CODES).length);
  assert.strictEqual(r.gates[0].id, 'organic_max_block_buy_wallets_low');
  assert.strictEqual(r.gates[5].id, 'epr_rebound_chase_5s_high');
});
console.log(`\n_test_wp_combo_k_arms: ${fail ? '失败 ' + fail : '全部通过'}`);
process.exitCode = fail ? 1 : 0;
