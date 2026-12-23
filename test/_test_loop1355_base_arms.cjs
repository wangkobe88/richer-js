#!/usr/bin/env node
'use strict';
// loop-20261220-1355Z 臂单测（FP150 / PT287）：
//   P-7 行为等价拆分后的 6 条独立原子臂（mm_early_wave_crowd / mm_early_first_block_pump /
//   mm_early_weak_momentum / mm_early_never_dipped_floor / mm_early_low_block_net_buy / mm_early_holders_crowded）
//   + high_hold_anchor_whale_buy（anchor15sMaxBuyBnb >= 0.2943118412427969）
//   + mm_late_weak_rebound_pit（reboundFromLow5sPct <= 14.58）
// 覆盖：6 臂 OR 并集与原组合条件逐位等价、恰线/逐键 fail-open、各臂仅对应 pointType policy 激活、
// 可单独拆臂（只激活 5 臂时命中集合按预期变化）、门行三元组/类别镜像/导出。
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
const P7_ARMS = ['mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded'];
const ARMS = [...P7_ARMS, 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit'];
const ARM_FNS = {
  mm_early_wave_crowd: FP.armMmEarlyWaveCrowd,
  mm_early_first_block_pump: FP.armMmEarlyFirstBlockPump,
  mm_early_weak_momentum: FP.armMmEarlyWeakMomentum,
  mm_early_never_dipped_floor: FP.armMmEarlyNeverDippedFloor,
  mm_early_low_block_net_buy: FP.armMmEarlyLowBlockNetBuy,
  mm_early_holders_crowded: FP.armMmEarlyHoldersCrowded,
};
// 原 P-7 组合条件的纯函数参照（用于行为等价对拍）
function legacyBadEntryQuality(tf) {
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const f = tf || {};
  const w = n(f.launchFirstWaveWallets), r = n(f.firstBlockRiseFromLaunchPct), er = n(f.earlyReturn),
    mv = n(f.launchMinVsFloorPct), nb = n(f.blkNetBuyRatioPct), hd = n(f.holdersExDust);
  return (w !== null && w >= 14) || (r !== null && r >= 71.84) || (er !== null && er <= 32.45)
    || (mv !== null && mv >= 59.83) || (nb !== null && nb <= 15.56) || (hd !== null && hd >= 24);
}

check('A1 版本 FP150 / PT287；6+2 臂登记（显式激活/门码/类别/导出）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  for (const a of ARMS) {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(a), a + ' 显式激活');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[a], [a]);
  }
  for (const a of P7_ARMS) assert.ok(FP.factorGateCategory(a), a + ' 有类别');
  assert.strictEqual(FP.factorGateCategory('high_hold_anchor_whale_buy'), 'participation');
  assert.strictEqual(FP.factorGateCategory('mm_late_weak_rebound_pit'), 'entry');
  assert.strictEqual(FP.MM_EARLY_WAVE_CROWD_MIN_WALLETS, 14);
  assert.strictEqual(FP.MM_EARLY_FIRST_BLOCK_PUMP_MIN_PCT, 71.84);
  assert.strictEqual(FP.MM_EARLY_WEAK_MOMENTUM_MAX_PCT, 32.45);
  assert.strictEqual(FP.MM_EARLY_NEVER_DIPPED_FLOOR_MIN_PCT, 59.83);
  assert.strictEqual(FP.MM_EARLY_LOW_BLOCK_NET_BUY_MAX_PCT, 15.56);
  assert.strictEqual(FP.MM_EARLY_HOLDERS_CROWDED_MIN, 24);
  assert.strictEqual(FP.HIGH_HOLD_ANCHOR_WHALE_BUY_MIN_BNB, 0.2943118412427969);
  assert.strictEqual(FP.MM_LATE_WEAK_REBOUND_PIT_MAX_PCT, 14.58);
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(!/function armMmEarlyBadEntryQuality\b/.test(fp), '旧复合臂函数已移除');
});

check('A2 激活表：P-7 六原子臂仅 early_confirm 激活；另两臂各仅对应类型；可单独拆任一臂', () => {
  const want = Object.fromEntries([...P7_ARMS.map((a) => [a, 'mm_early_confirm']), ['mm_late_weak_rebound_pit', 'market_maker_late_pit'], ['high_hold_anchor_whale_buy', 'high_hold_retail']]);
  for (const [a, tid] of Object.entries(want)) {
    const on = PTR.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(a)).map((t) => t.id);
    assert.deepStrictEqual(on, [tid], a + ' 仅由 ' + tid + ' 激活');
  }
  const early = PTR.POINT_TYPES.find((t) => t.id === 'mm_early_confirm');
  for (const a of P7_ARMS) assert.ok(early.policy.factorCheckArmActivate.includes(a), 'early 含 ' + a);
});

check('B1 P-7 六原子臂恰线 + 逐键 fail-open + 与原 6-OR 行为逐位等价', () => {
  const good = { launchFirstWaveWallets: 13, firstBlockRiseFromLaunchPct: 71.83, earlyReturn: 32.46, launchMinVsFloorPct: 59.82, blkNetBuyRatioPct: 15.57, holdersExDust: 23 };
  const expect = {
    mm_early_wave_crowd: ['launchFirstWaveWallets', 14],
    mm_early_first_block_pump: ['firstBlockRiseFromLaunchPct', 71.84],
    mm_early_weak_momentum: ['earlyReturn', 32.45],
    mm_early_never_dipped_floor: ['launchMinVsFloorPct', 59.83],
    mm_early_low_block_net_buy: ['blkNetBuyRatioPct', 15.56],
    mm_early_holders_crowded: ['holdersExDust', 24],
  };
  for (const a of P7_ARMS) {
    const fn = ARM_FNS[a];
    assert.strictEqual(fn(good).hit, false, a + ' 恰线下放行');
    const [k, line] = expect[a];
    assert.strictEqual(fn({ ...good, [k]: line }).hit, true, a + ' 恰线命中');
  }
  // 逐键 null/NaN/Infinity/'1'/undefined → 该原子臂 fail-open，且不命中
  for (const k of Object.keys(good)) {
    const arm = P7_ARMS.find((a) => expect[a][0] === k);
    for (const bad of [undefined, null, NaN, Infinity, '1']) {
      const tf = { ...good, [k]: bad };
      assert.strictEqual(ARM_FNS[arm](tf).hit, false, `${arm} ${k}=${String(bad)} fail-open`);
      assert.strictEqual(ARM_FNS[arm](tf)[k], null);
    }
  }
  // 行为等价：随机穷举 0/恰线-0.01/恰线/恰线+0.01/缺失 组合，6 臂任一命中 ≡ 原 6-OR
  const vals = { launchFirstWaveWallets: [13, 13.99, 14, 20, null], firstBlockRiseFromLaunchPct: [71.83, 71.84, 80, null], earlyReturn: [32.44, 32.45, 32.46, 0, null], launchMinVsFloorPct: [59.82, 59.83, 70, null], blkNetBuyRatioPct: [15.55, 15.56, 15.57, 0, null], holdersExDust: [23, 24, 30, null] };
  const keys = Object.keys(vals);
  let checked = 0;
  for (const w of vals[keys[0]]) for (const r of vals[keys[1]]) for (const er of vals[keys[2]]) for (const mv of vals[keys[3]]) for (const nb of vals[keys[4]]) for (const hd of vals[keys[5]]) {
    const tf = { launchFirstWaveWallets: w, firstBlockRiseFromLaunchPct: r, earlyReturn: er, launchMinVsFloorPct: mv, blkNetBuyRatioPct: nb, holdersExDust: hd };
    const union = P7_ARMS.some((a) => ARM_FNS[a](tf).hit);
    assert.strictEqual(union, legacyBadEntryQuality(tf), JSON.stringify(tf));
    checked++;
  }
  assert.ok(checked >= 5000, '穷举组合数 ' + checked);
  assert.deepStrictEqual(ARM_FNS.mm_early_wave_crowd({}), { hit: false, launchFirstWaveWallets: null });
  assert.strictEqual(ARM_FNS.mm_early_wave_crowd(null).hit, false);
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

check('C1 未激活只展示；armAllow 激活才拦；可单独拆任一条 P-7 臂', () => {
  const tf = { launchFirstWaveWallets: 16, firstBlockRiseFromLaunchPct: 80, earlyReturn: 10, launchMinVsFloorPct: 70, blkNetBuyRatioPct: 10, holdersExDust: 30, anchor15sMaxBuyBnb: 0.5, reboundFromLow5sPct: 5 };
  for (const id of ARMS) {
    const a = FP.evaluateFactorPreBuy(clean(), { trendFactors: tf });
    assert.deepStrictEqual([a.pass, a.reason], [true, null], id + ' 未激活放行');
    assert.deepStrictEqual(triple(a, id), [true, false, false], id + ' 门行未激活');
    const b = FP.evaluateFactorPreBuy(clean(), { armAllow: [id], trendFactors: tf });
    assert.strictEqual(b.pass, false, id + ' armAllow 激活拒');
    assert.strictEqual(b.reason, id, id + ' 拒因即该臂');
    assert.deepStrictEqual(triple(b, id), [true, true, true], id + ' 门行激活拦');
    const miss = FP.evaluateFactorPreBuy(clean(), { armAllow: [id], trendFactors: {} });
    assert.deepStrictEqual([miss.pass, miss.reason], [true, null]);
    assert.deepStrictEqual(triple(miss, id), [false, true, false]);
  }
  // 6 臂同时激活 + 多重命中：只拆掉 wave_crowd 后该条件不再拦（其它命中仍拦）
  const multi = { launchFirstWaveWallets: 16, earlyReturn: 10 };
  const all6 = FP.evaluateFactorPreBuy(clean(), { armAllow: P7_ARMS, trendFactors: multi });
  assert.strictEqual(all6.pass, false);
  const armsHit = row(all6, 'mm_early_wave_crowd').hit && row(all6, 'mm_early_weak_momentum').hit;
  assert.strictEqual(armsHit, true);
  const withoutWave = P7_ARMS.filter((a) => a !== 'mm_early_wave_crowd');
  const r2 = FP.evaluateFactorPreBuy(clean(), { armAllow: withoutWave, trendFactors: { launchFirstWaveWallets: 16 } });
  assert.deepStrictEqual([r2.pass, r2.reason], [true, null], '拆掉 wave_crowd 后单条件不再拦');
});

check('C2 门行 label / value / line / 类别 + 只读 fire 因子表', () => {
  const r = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: { launchFirstWaveWallets: 16, earlyReturn: 10, holdersExDust: 30, anchor15sMaxBuyBnb: 0.5, reboundFromLow5sPct: 5 } });
  assert.strictEqual(row(r, 'mm_early_wave_crowd').category, 'participation');
  assert.ok(row(r, 'mm_early_wave_crowd').value.includes('16'));
  assert.ok(row(r, 'mm_early_wave_crowd').line.includes('launchFirstWaveWallets >= 14'));
  assert.ok(row(r, 'mm_early_first_block_pump').value.includes('—'));
  assert.ok(row(r, 'mm_early_weak_momentum').value.includes('10%'));
  assert.ok(row(r, 'mm_early_holders_crowded').value.includes('30'));
  assert.strictEqual(row(r, 'mm_early_low_block_net_buy').category, 'dumping');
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
  for (const a of P7_ARMS) assert.ok(new RegExp(`${a}:\\s*'(entry|participation|dumping)'`).test(js), 'js 镜像 ' + a);
  assert.ok(/high_hold_anchor_whale_buy:\s*'participation'/.test(js));
  assert.ok(/mm_late_weak_rebound_pit:\s*'entry'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('/static/js/experiment_signals.js?v=505'));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
  for (const fnName of ['armMmEarlyWaveCrowd', 'armMmEarlyFirstBlockPump', 'armMmEarlyWeakMomentum', 'armMmEarlyNeverDippedFloor', 'armMmEarlyLowBlockNetBuy', 'armMmEarlyHoldersCrowded']) assert.ok(fp.includes(`function ${fnName}(tf)`), '存在函数 ' + fnName);
  assert.ok(fp.includes('...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
});

console.log(`\n_test_loop1355_base_arms: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
