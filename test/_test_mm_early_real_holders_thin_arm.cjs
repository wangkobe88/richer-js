#!/usr/bin/env node
'use strict';
// T430：做市买点帧门·早买真实持币者过少臂 mm_early_real_holders_thin（FP150 / PT287）零 DB 零网络单测
// 判据 = FA 既有键 holdersExSybil <= 2（2026-12-22 名单刷新重校准 9→2；净持仓钱包数剔除 sybil 大簇正净持仓钱包后的真实持币人数）→ 拒；
//   键缺席 / 非有限数 fail-open；显式激活臂，仅 mm_early_confirm 激活。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');

const ARM = 'mm_early_real_holders_thin';
const EARLY_ID = 'mm_early_confirm';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmEarlyRealHoldersThin;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const cleanSnapshot = () => ({
  ticks: 40, anchorTickCount: 40, ageSec: 25,
  totalVolumeBnb: 12, totalBuyBnb: 8, totalSellBnb: 4, uniqueWallets: 25,
  derived: {
    pvp: { reason: null, bigBuyers: 5, retailOnly: false },
    activity: { level: 'high', branch: 'high_alive' },
    tail: { reason: null, branch: 'ok' },
    famous: { reason: null, branch: 'none' },
    launch: { dom: 10 },
    win60: { buys: 20, sells: 5, buyBnb: 5, sellBnb: 1 },
    win30: { buys: 12, sells: 3, buyBnb: 3, sellBnb: 0.5 },
    win120: { buys: 30, sells: 8, buyBnb: 7, sellBnb: 1.5, tpm: 30 },
  },
});
const row = (r) => r.gates.find((g) => g.id === ARM);
const triple = (r) => { const g = row(r); return [g.hit, g.activated, g.blocked]; };
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 版本 FP176 / PT323；常量 2；显式激活臂集/门码表/类别/确认帧补门不跳过', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_EARLY_REAL_HOLDERS_THIN_MAX, 2);
  assert.strictEqual(typeof FP.armMmEarlyRealHoldersThin, 'function');
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '触发帧当场拒，不走确认帧补门跳过');
});
check('A2 真值表：≤2 命中（2/1/0）；2.01/3/9 放行；缺席/非有限数 fail-open 读数 null', () => {
  assert.deepStrictEqual(arm({ holdersExSybil: 2 }), { hit: true, holdersExSybil: 2 });
  assert.deepStrictEqual(arm({ holdersExSybil: 1 }), { hit: true, holdersExSybil: 1 });
  assert.deepStrictEqual(arm({ holdersExSybil: 0 }), { hit: true, holdersExSybil: 0 });
  assert.deepStrictEqual(arm({ holdersExSybil: 2.01 }), { hit: false, holdersExSybil: 2.01 });
  assert.deepStrictEqual(arm({ holdersExSybil: 3 }), { hit: false, holdersExSybil: 3 });
  assert.deepStrictEqual(arm({ holdersExSybil: 9 }), { hit: false, holdersExSybil: 9 });
  for (const bad of [null, undefined, NaN, Infinity, -Infinity, '2']) {
    assert.deepStrictEqual(arm({ holdersExSybil: bad }), { hit: false, holdersExSybil: null });
  }
  for (const tf of [null, undefined, {}]) assert.deepStrictEqual(arm(tf), { hit: false, holdersExSybil: null });
});

console.log('B. 注册与激活面');
check('B1 仅 mm_early_confirm 激活（末位）；普通做市/强势/低位/后段/新类型不激活', () => {
  assert.strictEqual(pol(EARLY_ID).factorCheckArmActivate.slice(-13)[0], ARM);
  assert.strictEqual(pol(EARLY_ID).factorCheckArmActivate.length, 34);
  assert.strictEqual(pol(EARLY_ID).factorCheckArmActivate.filter((a) => a === ARM).length, 1);
  for (const t of PTR.POINT_TYPES) {
    if (t.id === EARLY_ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
  const reg = PTR.POINT_TYPES.find((t) => t.id === EARLY_ID);
  assert.ok(!reg.condition.includes('holdersExSybil'));
});
check('B2 前端镜像与模板版本', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_early_real_holders_thin:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 497, `模板版本 ${v}`);
});

console.log('C. 真门层分派（mm_early_confirm policy）');
check('C1 2 拒 reason=mm_early_real_holders_thin；2.01/缺席/null 放行；未激活只展示不拦；cheatOnly 不激活', () => {
  const hit = viaReg(pol(EARLY_ID), { holdersExSybil: 2 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  for (const tf of [{ holdersExSybil: 2.01 }, { holdersExSybil: null }, {}]) {
    const ok = viaReg(pol(EARLY_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
  const off = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['mm_holder_stall'], trendFactors: { holdersExSybil: 2 } });
  assert.deepStrictEqual([off.pass, off.reason], [true, null]);
  assert.deepStrictEqual(triple(off), [true, false, false]);
  const cheatOnly = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: { holdersExSybil: 2 } });
  assert.deepStrictEqual([cheatOnly.pass, cheatOnly.reason], [true, null]);
});
check('C2 门行 label / value / line / category；缺席值如实「—」；更前臂同命中时领拒因=更前臂', () => {
  const r = viaReg(pol(EARLY_ID), { holdersExSybil: 2 });
  const g = row(r);
  assert.strictEqual(g.label, '参与结构·早买真实持币者过少');
  assert.ok(g.value.includes(' 2'), g.value);
  assert.ok(g.line.includes('holdersExSybil <= 2'));
  assert.strictEqual(g.category, 'participation');
  const miss = viaReg(pol(EARLY_ID), {});
  assert.ok(row(miss).value.includes('—'));
  assert.strictEqual(row(miss).hit, false);
  const both = viaReg(pol(EARLY_ID), { holdersExSybil: 2, athVsFloorPct: 200 });
  assert.strictEqual(both.reason, 'mm_early_high_ath');
  assert.ok(both.arms.includes(ARM));
  assert.ok(both.gates.some((x) => x.id === 'mm_early_high_ath' && x.blocked));
  assert.ok(both.gates.some((x) => x.id === ARM && x.blocked));
});

console.log('D. 接线源码锁');
check('D1 因子门源码：臂函数 / 评估调用 / onlyHits / buildFactorGates / 门行 / 导出', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';") && fp.includes('T430'));
  assert.ok(fp.includes('function armMmEarlyRealHoldersThin(tf)'));
  assert.ok(fp.includes("const mmEarlyRealHoldersThin = evalArm('mm_early_real_holders_thin', () => armMmEarlyRealHoldersThin(opts.trendFactors || null));"));
  assert.ok(fp.includes('...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, mmEarlyFirstBlockSupplyHigh, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'mm_early_real_holders_thin', label: '参与结构·早买真实持币者过少',"));
  assert.ok(fp.includes("mm_early_real_holders_thin: ['mm_early_real_holders_thin'],"));
  assert.ok(fp.includes("mm_early_real_holders_thin: 'participation'"));
  assert.ok(fp.includes("'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_early_huge_block_buy', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump', 'mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'mm_early_first_block_supply_high']);"));
  assert.ok(fp.includes('MM_EARLY_REAL_HOLDERS_THIN_MAX, armMmEarlyRealHoldersThin,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc) && /T430/.test(rsrc));
  assert.ok(rsrc.includes("'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"));});

console.log(`\n_test_mm_early_real_holders_thin_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
