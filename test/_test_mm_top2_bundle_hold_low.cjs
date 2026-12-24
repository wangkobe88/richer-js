#!/usr/bin/env node
'use strict';
// T423：做市买点帧门·前两大捆绑簇持仓过低臂 mm_top2_bundle_hold_low（FP140 / PT280）零 DB 零网络单测
// 判据 = FA 既有键 top2BundleClusterHoldCircPct <= 12 ∧ famousLifetimeBuyBnb < 1.0（A1 K5 32.3→12）
//   （前两大捆绑簇持仓占流通 ≤12% 且 famous 买入额 < 1.0 BNB → 拒；famous 高热 ≥1.0 BNB 豁免；键缺席/非有限数 fail-open）；
//   显式激活臂，仅 market_maker_late_pit（+ 未激活 sibling late_pit_shakeout_reclaim）policy 激活。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const GL = require('../src/trading-engine/core/gate-layer.js');

const ARM = 'mm_top2_bundle_hold_low';
const K_HOLD = 'top2BundleClusterHoldCircPct';
const K_FAMOUS = 'famousLifetimeBuyBnb';
const MM_LATE = ['late_pit_shakeout_reclaim', 'market_maker_late_pit'];
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmTop2BundleHoldLow;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });

console.log('A. 判据真值表 + 常量 + 注册');
check('A1 版本 FP140 / PT280；常量 12 / 1.0；注册：显式激活臂集末位、门码 [本臂]、类别=参与结构、导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT, 12);
  assert.strictEqual(FP.MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB, 1.0);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(41))[0], ARM, '显式激活臂集倒数第十一位');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(41))[0], ARM, '门码表倒数第十一位');
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '未加入确认帧补门跳过（仅后段做市激活）');
});
check('A2 真值表：<=12 且 famousLifetimeBuyBnb<1.0 命中；恰线 12/0.999 命中；12.01 不命中；famous 高热（>=1.0 BNB）豁免不命中；缺证据 fail-open', () => {
  assert.strictEqual(arm({ [K_HOLD]: 12, [K_FAMOUS]: 0 }).hit, true, '恰线 12 命中');
  assert.strictEqual(arm({ [K_HOLD]: 10, [K_FAMOUS]: 0 }).hit, true);
  assert.strictEqual(arm({ [K_HOLD]: 8.2, [K_FAMOUS]: 0.999 }).hit, true, 'famous 未到高热线（0.999）仍命中');
  assert.strictEqual(arm({ [K_HOLD]: 12.01, [K_FAMOUS]: 0 }).hit, false, '12.01 不命中');
  assert.strictEqual(arm({ [K_HOLD]: 34.4, [K_FAMOUS]: 0 }).hit, false);
  assert.strictEqual(arm({ [K_HOLD]: 10, [K_FAMOUS]: 1.0 }).hit, false, 'famous 高热豁免恰线（=1.0 BNB）');
  assert.strictEqual(arm({ [K_HOLD]: 8.2, [K_FAMOUS]: 5 }).hit, false, 'famous 高热豁免（=5 BNB）');
  assert.strictEqual(arm({ [K_HOLD]: 10 }).hit, false, '缺 famous 键 fail-open 不命中');
  assert.strictEqual(arm({ [K_FAMOUS]: 0 }).hit, false, '缺 top2 键 fail-open 不命中');
  for (const tf of [null, undefined, {}, { [K_HOLD]: null, [K_FAMOUS]: 0 }, { [K_HOLD]: NaN, [K_FAMOUS]: 0 },
    { [K_HOLD]: 10, [K_FAMOUS]: null }, { [K_HOLD]: 10, [K_FAMOUS]: NaN }, { [K_HOLD]: '20', [K_FAMOUS]: 0 }, { [K_HOLD]: Infinity, [K_FAMOUS]: 0 }]) {
    assert.strictEqual(arm(tf).hit, false, JSON.stringify(tf));
  }
  assert.deepStrictEqual(arm({ [K_HOLD]: 12, [K_FAMOUS]: 0 }), { hit: true, [K_HOLD]: 12, [K_FAMOUS]: 0 });
  assert.deepStrictEqual(arm({}), { hit: false, [K_HOLD]: null, [K_FAMOUS]: null });
});

console.log('B. 激活面 / 门层分派');
check('B1 激活面=仅后段做市（late_pit_shakeout_reclaim + market_maker_late_pit）；清单末位；其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, MM_LATE);
  assert.strictEqual(pol('late_pit_shakeout_reclaim').factorCheckArmActivate.slice(-1)[0], ARM, 'late_pit_shakeout_reclaim 清单末位');
  assert.strictEqual(pol('market_maker_late_pit').factorCheckArmActivate.slice(-5)[0], ARM, 'market_maker_late_pit 清单倒数第三（P-20261224-1510 末位追加）');
  assert.deepStrictEqual(pol('market_maker_late_pit').factorCheckArmActivate,
    ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', ARM, 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_late_famous_follow_crowd']);
  for (const t of PTR.POINT_TYPES) {
    if (MM_LATE.includes(t.id)) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('B2 真门层分派（后段做市 policy）：命中 → 拒；famous 高热/高值/键缺席 → 过；普通做市币 policy 不激活本臂（只展示）', () => {
  const lp = pol('market_maker_late_pit');
  const hit = viaReg(lp, { [K_HOLD]: 10, [K_FAMOUS]: 0 });
  assert.deepStrictEqual([hit.pass, hit.reason], [false, ARM]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ [K_HOLD]: 10, [K_FAMOUS]: 1.0 }, { [K_HOLD]: 10, [K_FAMOUS]: 2.5 }, { [K_HOLD]: 34.4, [K_FAMOUS]: 0 }, {}, { [K_HOLD]: 10 }]) {
    const ok = viaReg(lp, tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
  const rp = viaReg(pol('market_maker_regular_pit'), { [K_HOLD]: 10, [K_FAMOUS]: 0 });
  assert.strictEqual(rp.pass, true);
  assert.strictEqual(rp.reason, null);
  assert.deepStrictEqual(triple(rp), [true, false, false], 'hit 原始命中展示 / activated=false / blocked=false');
});
check('B3 链序：末位追加——mm_dev_partial_sell 同命中时前臂领拒；仅本臂命中时本臂领拒', () => {
  const lp = pol('market_maker_late_pit');
  const both = viaReg(lp, { devSelfBuySupplyPct: 11.23, devHoldSupplyPct: 6.06, [K_HOLD]: 10, [K_FAMOUS]: 0 });
  assert.strictEqual(both.reason, 'mm_dev_partial_sell');
  assert.ok(both.arms.includes(ARM) && both.arms.includes('mm_dev_partial_sell'));
  const only = viaReg(lp, { devSelfBuySupplyPct: 11.23, devHoldSupplyPct: 9, [K_HOLD]: 10, [K_FAMOUS]: 0 });
  assert.strictEqual(only.reason, ARM);
  assert.deepStrictEqual(only.arms, [ARM]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别 / 命中；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [K_HOLD]: 11.1, [K_FAMOUS]: 0.25 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (40)], ARM);
  const g = row(r);
  assert.strictEqual(g.label, '参与结构·前两大捆绑簇持仓过低');
  assert.ok(g.value.includes('11.1%') && g.value.includes('famous买入 0.25 BNB'), g.value);
  assert.ok(g.line.includes('top2BundleClusterHoldCircPct <= 12') && g.line.includes('famousLifetimeBuyBnb < 1') && g.line.includes('famous 高热'), g.line);
  assert.strictEqual(g.category, 'participation');
  assert.strictEqual(g.hit, true);
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板版本 ≥495', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_top2_bundle_hold_low:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 495, `模板版本 ${v}`);
});
check('C3 接线源码锁：FP 常量/臂函数/门行/类别/门码/onlyHits/buildFactorGates/导出；注册表恰 2 处；PT280 版本', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('function armMmTop2BundleHoldLow(tf)'));
  assert.ok(fp.includes('const MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT = 12;') && fp.includes('const MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB = 1.0;'));
  assert.ok(fp.includes("id: 'mm_top2_bundle_hold_low', label: '参与结构·前两大捆绑簇持仓过低',"));
  assert.ok(fp.includes("mm_top2_bundle_hold_low: 'participation'") && fp.includes("mm_top2_bundle_hold_low: ['mm_top2_bundle_hold_low']"));
  assert.ok(fp.includes('...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes('MM_TOP2_BUNDLE_HOLD_LOW_MAX_PCT, MM_TOP2_BUNDLE_HOLD_LOW_FAMOUS_MAX_BNB, armMmTop2BundleHoldLow,'));
  assert.ok(fp.includes('f.famousLifetimeBuyBnb') && !fp.includes('f.famousLifetimeBuyN'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.strictEqual((rsrc.match(/'mm_top2_bundle_hold_low'/g) || []).length, 2, '注册表带引号臂码恰 2 处（后段做市 + 洗盘收复候选）');
  assert.ok(rsrc.includes("factorCheckArmActivate: ['mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low'],"));
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc));
  const late = PTR.POINT_TYPES.find((t) => t.id === 'market_maker_late_pit').condition;
  for (const frag of ['actTotalBnb >= 2.5', 'actTradesPerSec >= 2.5', 'chg30Pct >= 10', 'athVsLaunchPct <= 300']) {
    assert.ok(late.includes(frag), `T421 四线保留：${frag}`);
  }
  assert.ok(!late.includes(K_HOLD) && !late.includes('famousLifetimeBuyBnb'), '触发层 condition 不含本臂键（门臂不改判据）');
});

console.log(`\n_test_mm_top2_bundle_hold_low: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
