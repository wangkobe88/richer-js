#!/usr/bin/env node
'use strict';
// loop-20261220-1355Z 公共对照臂（base-arms，FP143 / PT285）零 DB 零网络单测：
//   mm_early_bad_entry_quality（6 子句 OR）/ high_hold_anchor_whale_buy（anchor15sMaxBuyBnb >= 0.2943118412427969）
//   / mm_late_weak_rebound_pit（reboundFromLow5sPct <= 14.58）
// 三条显式激活臂均未进任何 policy（对照提交与 PT285/FP142 行为一致）；覆盖真值表/恰线/逐子键 fail-open/
// 仅 armAllow 激活才拦/门行三元组/类别镜像/导出。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const row = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const ARMS = ['mm_early_bad_entry_quality', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit'];

check('A1 版本 FP143 / PT285；三条臂登记（显式激活/门码/类别/导出）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP143');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT285');
  for (const a of ARMS) {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(a), a + ' 显式激活');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[a], [a]);
  }
  assert.strictEqual(FP.factorGateCategory('mm_early_bad_entry_quality'), 'entry');
  assert.strictEqual(FP.factorGateCategory('high_hold_anchor_whale_buy'), 'participation');
  assert.strictEqual(FP.factorGateCategory('mm_late_weak_rebound_pit'), 'entry');
  assert.strictEqual(FP.MM_EARLY_BAD_ENTRY_WAVE_WALLETS_MIN, 14);
  assert.strictEqual(FP.MM_EARLY_BAD_ENTRY_FIRST_BLOCK_RISE_MIN_PCT, 71.84);
  assert.strictEqual(FP.MM_EARLY_BAD_ENTRY_RETURN_MAX_PCT, 32.45);
  assert.strictEqual(FP.MM_EARLY_BAD_ENTRY_MIN_VS_FLOOR_MIN_PCT, 59.83);
  assert.strictEqual(FP.MM_EARLY_BAD_ENTRY_BLK_NET_BUY_MAX_PCT, 15.56);
  assert.strictEqual(FP.MM_EARLY_BAD_ENTRY_HOLDERS_MAX, 24);
  assert.strictEqual(FP.HIGH_HOLD_ANCHOR_WHALE_BUY_MIN_BNB, 0.2943118412427969);
  assert.strictEqual(FP.MM_LATE_WEAK_REBOUND_PIT_MAX_PCT, 14.58);
});

check('A2 combo 处理臂：三条臂各自仅由对应 pointType policy 激活（单变量跨类型）', () => {
  const want = { mm_early_bad_entry_quality: 'mm_early_confirm', mm_late_weak_rebound_pit: 'market_maker_late_pit', high_hold_anchor_whale_buy: 'high_hold_retail' };
  for (const [a, tid] of Object.entries(want)) {
    const on = PTR.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(a)).map((t) => t.id);
    assert.deepStrictEqual(on, [tid], a + ' 仅由 ' + tid + ' 激活');
  }
});

check('B1 mm_early_bad_entry_quality 真值表/恰线/逐子键 fail-open', () => {
  const good = { launchFirstWaveWallets: 13, firstBlockRiseFromLaunchPct: 71.83, earlyReturn: 32.46, launchMinVsFloorPct: 59.82, blkNetBuyRatioPct: 15.57, holdersExDust: 23 };
  assert.strictEqual(FP.armMmEarlyBadEntryQuality(good).hit, false);
  assert.strictEqual(FP.armMmEarlyBadEntryQuality({ ...good, launchFirstWaveWallets: 14 }).hit, true);
  assert.strictEqual(FP.armMmEarlyBadEntryQuality({ ...good, firstBlockRiseFromLaunchPct: 71.84 }).hit, true);
  assert.strictEqual(FP.armMmEarlyBadEntryQuality({ ...good, earlyReturn: 32.45 }).hit, true);
  assert.strictEqual(FP.armMmEarlyBadEntryQuality({ ...good, launchMinVsFloorPct: 59.83 }).hit, true);
  assert.strictEqual(FP.armMmEarlyBadEntryQuality({ ...good, blkNetBuyRatioPct: 15.56 }).hit, true);
  assert.strictEqual(FP.armMmEarlyBadEntryQuality({ ...good, holdersExDust: 24 }).hit, true);
  // 逐子键缺失/null/非有限数 → 该子句 fail-open（不命中），其它合法命中子句仍可命中
  for (const k of Object.keys(good)) {
    for (const bad of [undefined, null, NaN, Infinity, '1']) {
      const tf = { ...good, [k]: bad };
      assert.strictEqual(FP.armMmEarlyBadEntryQuality(tf).hit, false, `${k}=${String(bad)} 应 fail-open`);
      assert.strictEqual(FP.armMmEarlyBadEntryQuality(tf)[k], null);
    }
  }
  // 单键缺失不影响其它子句命中
  const one = { launchFirstWaveWallets: 20, earlyReturn: null, holdersExDust: '2' };
  const r = FP.armMmEarlyBadEntryQuality(one);
  assert.strictEqual(r.hit, true);
  assert.strictEqual(r.launchFirstWaveWallets, 20);
  assert.strictEqual(r.earlyReturn, null);
  assert.strictEqual(r.holdersExDust, null);
  assert.deepStrictEqual(FP.armMmEarlyBadEntryQuality({}), {
    hit: false, launchFirstWaveWallets: null, firstBlockRiseFromLaunchPct: null, earlyReturn: null,
    launchMinVsFloorPct: null, blkNetBuyRatioPct: null, holdersExDust: null,
  });
  assert.strictEqual(FP.armMmEarlyBadEntryQuality(null).hit, false);
});

check('B2 high_hold_anchor_whale_buy 恰线 / fail-open', () => {
  assert.strictEqual(FP.armHighHoldAnchorWhaleBuy({ anchor15sMaxBuyBnb: 0.2943118412427969 }).hit, true);
  assert.strictEqual(FP.armHighHoldAnchorWhaleBuy({ anchor15sMaxBuyBnb: 0.2943 }).hit, false);
  assert.strictEqual(FP.armHighHoldAnchorWhaleBuy({ anchor15sMaxBuyBnb: 1 }).hit, true);
  for (const v of [undefined, null, NaN, Infinity, '0.5']) {
    const r = FP.armHighHoldAnchorWhaleBuy(v === undefined ? {} : { anchor15sMaxBuyBnb: v });
    assert.strictEqual(r.hit, false);
    assert.strictEqual(r.anchor15sMaxBuyBnb, null);
  }
});

check('B3 mm_late_weak_rebound_pit 恰线 / fail-open', () => {
  assert.strictEqual(FP.armMmLateWeakReboundPit({ reboundFromLow5sPct: 14.58 }).hit, true);
  assert.strictEqual(FP.armMmLateWeakReboundPit({ reboundFromLow5sPct: 14.59 }).hit, false);
  assert.strictEqual(FP.armMmLateWeakReboundPit({ reboundFromLow5sPct: 0 }).hit, true);
  for (const v of [undefined, null, NaN, Infinity, '14']) {
    const r = FP.armMmLateWeakReboundPit(v === undefined ? {} : { reboundFromLow5sPct: v });
    assert.strictEqual(r.hit, false);
    assert.strictEqual(r.reboundFromLow5sPct, null);
  }
});

check('C1 未激活只展示；armAllow 激活才拦（门行三元组）', () => {
  const cases = [
    ['mm_early_bad_entry_quality', { earlyReturn: 0 }],
    ['high_hold_anchor_whale_buy', { anchor15sMaxBuyBnb: 0.5 }],
    ['mm_late_weak_rebound_pit', { reboundFromLow5sPct: 5 }],
  ];
  for (const [id, tf] of cases) {
    const a = FP.evaluateFactorPreBuy(clean(), { trendFactors: tf });
    assert.deepStrictEqual([a.pass, a.reason], [true, null], id + ' 未激活放行');
    assert.deepStrictEqual(triple(a, id), [true, false, false], id + ' 门行未激活');
    const b = FP.evaluateFactorPreBuy(clean(), { armAllow: [id], trendFactors: tf });
    assert.deepStrictEqual([b.pass, b.reason], [false, id], id + ' armAllow 激活拒');
    assert.deepStrictEqual(triple(b, id), [true, true, true], id + ' 门行激活拦');
    const miss = FP.evaluateFactorPreBuy(clean(), { armAllow: [id], trendFactors: {} });
    assert.deepStrictEqual([miss.pass, miss.reason], [true, null]);
    assert.deepStrictEqual(triple(miss, id), [false, true, false]);
  }
});

check('C2 门行 label / value / line / 类别 + 只读 fire 因子表', () => {
  const r = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: { launchFirstWaveWallets: 16, earlyReturn: 10, holdersExDust: 30, anchor15sMaxBuyBnb: 0.5, reboundFromLow5sPct: 5 } });
  const eb = row(r, 'mm_early_bad_entry_quality');
  assert.strictEqual(eb.category, 'entry');
  assert.ok(eb.value.includes('16') && eb.value.includes('10%') && eb.value.includes('30'), eb.value);
  assert.ok(eb.line.includes('launchFirstWaveWallets>=14') && eb.line.includes('earlyReturn<=32.45') && eb.line.includes('holdersExDust>=24'), eb.line);
  const aw = row(r, 'high_hold_anchor_whale_buy');
  assert.strictEqual(aw.category, 'participation');
  assert.ok(aw.value.includes('0.5B'), aw.value);
  assert.ok(aw.line.includes('0.2943118412427969'), aw.line);
  const wr = row(r, 'mm_late_weak_rebound_pit');
  assert.strictEqual(wr.category, 'entry');
  assert.ok(wr.value.includes('5%'), wr.value);
  assert.ok(wr.line.includes('14.58%'), wr.line);
  const miss = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: {} });
  for (const id of ARMS) assert.ok(row(miss, id).value.includes('—'), id + ' 缺键显示 —');
});

check('D1 信号页镜像 / 模板版本 / 源码接线', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(/mm_early_bad_entry_quality:\s*'entry'/.test(js));
  assert.ok(/high_hold_anchor_whale_buy:\s*'participation'/.test(js));
  assert.ok(/mm_late_weak_rebound_pit:\s*'entry'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('/static/js/experiment_signals.js?v=499'));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP143';"));
  assert.ok(fp.includes('function armMmEarlyBadEntryQuality(tf)') && fp.includes('function armHighHoldAnchorWhaleBuy(tf)') && fp.includes('function armMmLateWeakReboundPit(tf)'));
  assert.ok(fp.includes('...mmEarlyBadEntryQualityCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode];'));
  assert.ok(fp.includes('mmEarlyBadEntryQuality, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, holderTrendLoss,'));
});

console.log(`\n_test_loop1355_base_arms: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
