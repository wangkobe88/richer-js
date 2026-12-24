'use strict';
// Combo K (FP181/PT328) 四新臂 + HHR/EPR 阈值收紧 + rhythm/low_pit 移除 post_peak：零 DB 零网络单测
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
check('mm_late_shape_broken: mmShapeBrokenStrictSec>=5（dormant：B 确认严格形态口径/回测锁存与 live 不同，不激活）', () => {
  assert.strictEqual(FP.armMmLateShapeBroken({ mmShapeBrokenStrictSec: 5 }).hit, true);
  assert.strictEqual(FP.armMmLateShapeBroken({ mmShapeBrokenStrictSec: 4.99 }).hit, false);
  assert.strictEqual(FP.armMmLateShapeBroken({}).hit, false);
  assert.ok(!pol('market_maker_late_pit').factorCheckArmActivate.includes('mm_late_shape_broken'));
  const r = via(pol('market_maker_late_pit').factorCheckArmActivate, { mmShapeBrokenStrictSec: 5 });
  assert.notStrictEqual(r.reason, 'mm_late_shape_broken');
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
  assert.strictEqual(r.gates[0].id, 'mm_early_launch_bundle_cluster_dom');
  assert.strictEqual(r.gates[10].id, 'epr_rebound_chase_5s_high');
});

check('版本/门数/注册顺序/仅目标类型激活', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
  const gk = Object.keys(FP.GATE_ARM_CODES);
  assert.deepStrictEqual(gk.slice(0, 12), ['mm_early_launch_bundle_cluster_dom','quiet_hold_post_bigbuy_churn_high','quiet_hold_mcap_low','quiet_hold_top2_concentrated','hhr_weak_rebound_low','organic_max_block_buy_wallets_low','hhr_price_vs_mean180_low','hmct_holders_ex_dust_low','organic_dev_selfbuy_high','confirm_age_stale','epr_rebound_chase_5s_high','mm_late_shape_broken']);
  const act = [...FP.ACTIVATION_ONLY_ARM_CODES];
  assert.deepStrictEqual(act.slice(0, 12), gk.slice(0, 12));
  const owners = (arm) => R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(arm)).map((t) => t.id);
  assert.deepStrictEqual(owners('confirm_age_stale'), ['mm_early_confirm']);
  assert.deepStrictEqual(owners('epr_rebound_chase_5s_high'), ['early_pullback_hold_refined']);
  assert.deepStrictEqual(owners('mm_late_shape_broken'), []);
  assert.deepStrictEqual(owners('mm_late_no_pit_drop'), ['market_maker_late_pit']);
  assert.strictEqual(pol('mm_early_confirm').factorCheckArmActivate[0], 'confirm_age_stale');
  assert.strictEqual(pol('mm_early_confirm').factorCheckArmActivate.length, 35);
  assert.deepStrictEqual(pol('early_pullback_hold_refined').factorCheckArmActivate.slice(0, 2), ['epr_rebound_chase_5s_high','epr_gmgn_crowd_high']);
  assert.deepStrictEqual(pol('market_maker_late_pit').factorCheckArmActivate.slice(0, 2), ['mm_late_no_pit_drop','mm_exact_roundtrip']);
});
check('四新臂 fail-open：null/NaN/Infinity/string/缺键', () => {
  for (const bad of [null, undefined, {}, { tokenAgeSec: NaN }, { tokenAgeSec: Infinity }, { tokenAgeSec: '9' }]) assert.strictEqual(FP.armConfirmAgeStale(bad).hit, false);
  for (const bad of [null, undefined, {}, { chg5Pct: NaN }, { chg5Pct: Infinity }, { chg5Pct: '25' }]) assert.strictEqual(FP.armEprReboundChase5sHigh(bad).hit, false);
  for (const bad of [null, undefined, {}, { mmShapeBrokenStrictSec: NaN }, { mmShapeBrokenStrictSec: Infinity }, { mmShapeBrokenStrictSec: '5' }]) assert.strictEqual(FP.armMmLateShapeBroken(bad).hit, false);
  for (const bad of [null, undefined, {}, { maxBlockDropPct: NaN }, { maxBlockDropPct: Infinity }, { maxBlockDropPct: '3' }]) assert.strictEqual(FP.armMmLateNoPitDrop(bad).hit, false);
  for (const bad of [null, undefined, {}, { tradesNetBuyRatioLongWin: NaN }, { tradesNetBuyRatioLongWin: '5' }]) assert.strictEqual(FP.armHighHoldNetBuyNegative(bad).hit, false);
  for (const bad of [null, undefined, {}, { maxBlockBuyWallets: NaN }, { maxBlockBuyWallets: '5' }]) assert.strictEqual(FP.armEprAbsMaxBlockBuyWalletsLow(bad).hit, false);
});
check('前端镜像类别 + 模板版本 + 门行文案', () => {
  const fs = require('fs');
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  for (const arm of ['confirm_age_stale','epr_rebound_chase_5s_high','mm_late_shape_broken','mm_late_no_pit_drop']) {
    assert.ok(new RegExp(arm + ":\\s*'entry'").test(js), arm);
  }
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('tradesNetBuyRatioLongWin <= ${HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT}%'));
  assert.ok(fp.includes('maxBlockBuyWallets <= ${EPR_ABS_MAX_BLOCK_BUY_WALLETS_MAX}'));
});
console.log(`\n_test_wp_combo_k_arms: ${fail ? '失败 ' + fail : '全部通过'}`);
process.exitCode = fail ? 1 : 0;
