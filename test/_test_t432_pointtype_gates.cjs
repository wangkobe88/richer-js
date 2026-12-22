#!/usr/bin/env node
'use strict';
// T432 5 条显式激活门控臂（FP150）零 DB 零网络单测：真值表/恰线/fail-open/门码/类别/门行/导出
const assert = require('assert');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + e.message); } }
const row = (res, id) => res.gates.find((g) => g.id === id);
const clean = () => ({ pvp: { status: 'pass' }, activity: { level: 'mid' }, famous: { status: 'none' }, tail: { status: 'none' }, domFall: { status: 'none' }, cd: {}, bd: {} });

check('版本 FP150 / 常量与显式激活集/门码/类别', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP170');
  assert.strictEqual(FP.HIGH_HOLD_SELL_TICK_HEAVY_MAX_BUY_RATIO_PCT, 56.71);
  assert.strictEqual(FP.HIGH_HOLD_ACT90_HEAVY_MIN_BNB, 6.7491026058394485);
  assert.strictEqual(FP.MM_REG_BLK_NET_BUY_WEAK_MAX_PCT, 50.59);
  assert.strictEqual(FP.MM_REG_ACT15S_OVERHEATED_MIN_BNB, 3.9668898916079063);
  assert.strictEqual(FP.MM_REG_POST_GAP_BUY_THIN_MAX_BNB, 0.594);
  const exp = {
    high_hold_sell_tick_heavy: 'participation', high_hold_act90_heavy: 'entry',
    mm_reg_blk_net_buy_weak: 'dumping', mm_reg_act15s_overheated: 'entry', mm_reg_post_gap_buy_thin: 'entry',
  };
  for (const [id, cat] of Object.entries(exp)) {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(id), id + ' 显式激活集');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[id], [id]);
    assert.strictEqual(FP.factorGateCategory(id), cat);
  }
});

check('真值表/恰线/fail-open：high_hold_sell_tick_heavy', () => {
  assert.strictEqual(FP.armHighHoldSellTickHeavy({ buyCountRatioPct: 56.71 }).hit, true);
  assert.strictEqual(FP.armHighHoldSellTickHeavy({ buyCountRatioPct: 56.7 }).hit, true);
  assert.strictEqual(FP.armHighHoldSellTickHeavy({ buyCountRatioPct: 56.72 }).hit, false);
  for (const v of [null, undefined, NaN, '50', Infinity]) assert.strictEqual(FP.armHighHoldSellTickHeavy({ buyCountRatioPct: v }).hit, false);
});
check('真值表/恰线/fail-open：high_hold_act90_heavy', () => {
  assert.strictEqual(FP.armHighHoldAct90Heavy({ actTotalBnb90s: 6.7491026058394485 }).hit, true);
  assert.strictEqual(FP.armHighHoldAct90Heavy({ actTotalBnb90s: 6.7491 }).hit, false);
  for (const v of [null, undefined, NaN, '7', Infinity]) assert.strictEqual(FP.armHighHoldAct90Heavy({ actTotalBnb90s: v }).hit, false);
});
check('真值表/恰线/fail-open：mm_reg_blk_net_buy_weak', () => {
  assert.strictEqual(FP.armMmRegBlkNetBuyWeak({ blkNetBuyRatioPct: 50.59 }).hit, true);
  assert.strictEqual(FP.armMmRegBlkNetBuyWeak({ blkNetBuyRatioPct: 50.6 }).hit, false);
  for (const v of [null, undefined, NaN, '50', Infinity]) assert.strictEqual(FP.armMmRegBlkNetBuyWeak({ blkNetBuyRatioPct: v }).hit, false);
});
check('真值表/恰线/fail-open：mm_reg_act15s_overheated', () => {
  assert.strictEqual(FP.armMmRegAct15sOverheated({ actTotalBnb15s: 3.9668898916079063 }).hit, true);
  assert.strictEqual(FP.armMmRegAct15sOverheated({ actTotalBnb15s: 3.9668 }).hit, false);
  for (const v of [null, undefined, NaN, '4', Infinity]) assert.strictEqual(FP.armMmRegAct15sOverheated({ actTotalBnb15s: v }).hit, false);
});
check('真值表/证据门：mm_reg_post_gap_buy_thin（maxGap=0 无空档 fail-open）', () => {
  assert.strictEqual(FP.armMmRegPostGapBuyThin({ legPostGapBuyBnb: 0.594, legMaxGapSec: 1 }).hit, true);
  assert.strictEqual(FP.armMmRegPostGapBuyThin({ legPostGapBuyBnb: 0.594, legMaxGapSec: 0 }).hit, false);
  assert.strictEqual(FP.armMmRegPostGapBuyThin({ legPostGapBuyBnb: 0, legMaxGapSec: 0 }).hit, false);
  assert.strictEqual(FP.armMmRegPostGapBuyThin({ legPostGapBuyBnb: 0, legMaxGapSec: null }).hit, false);
  assert.strictEqual(FP.armMmRegPostGapBuyThin({ legPostGapBuyBnb: 0.595, legMaxGapSec: 2 }).hit, false);
  for (const v of [null, undefined, NaN, '1', Infinity]) assert.strictEqual(FP.armMmRegPostGapBuyThin({ legPostGapBuyBnb: v, legMaxGapSec: 2 }).hit, false);
  assert.strictEqual(FP.armMmRegPostGapBuyThin({ legPostGapBuyBnb: 0.1, legMaxGapSec: -1 }).hit, false);
});

check('门行恒算不激活：5 门行存在 hit 真 activated/blocked 假；allow 激活才拦', () => {
  const cases = [
    ['high_hold_sell_tick_heavy', { buyCountRatioPct: 20 }],
    ['high_hold_act90_heavy', { actTotalBnb90s: 20 }],
    ['mm_reg_blk_net_buy_weak', { blkNetBuyRatioPct: -10 }],
    ['mm_reg_act15s_overheated', { actTotalBnb15s: 10 }],
    ['mm_reg_post_gap_buy_thin', { legPostGapBuyBnb: 0.1, legMaxGapSec: 2 }],
  ];
  for (const [id, tf] of cases) {
    const a = FP.evaluateFactorPreBuy(clean(), { trendFactors: tf });
    assert.deepStrictEqual([row(a, id).hit, row(a, id).activated, row(a, id).blocked], [true, false, false], id + ' 未激活只展示');
    const b = FP.evaluateFactorPreBuy(clean(), { armAllow: [id], trendFactors: tf });
    assert.deepStrictEqual([b.pass, b.reason, row(b, id).hit, row(b, id).activated, row(b, id).blocked], [false, id, true, true, true], id + ' 激活后拦');
  }
});
check('源码导出与信号页镜像', () => {
  const fs = require('fs'), path = require('path');
  const js = fs.readFileSync(path.join(__dirname, '../src/web/static/js/experiment_signals.js'), 'utf8');
  for (const id of ['high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit']) assert.ok(js.includes(id + ':'), id + ' 镜像');
});
console.log(`\n_test_t432_pointtype_gates: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
