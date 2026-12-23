#!/usr/bin/env node
// 单测：T415 高点站住臂·首笔高市值回落门 high_hold_launch_mcap_dump（FP140 / PT280）零 DB 零网络
//   - 判据：首笔成交价折算市值 launchMarketCapBnb = marketCap × firstPrice / currentPrice > 25 BNB
//     ∧ earlyReturn < 0（当前价低于首笔成交价）→ 拒；任一键缺席/非有限数 fail-open
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const ARM = 'high_hold_launch_mcap_dump';
const ID = 'high_hold_retail';
const ENTRY = PTR.POINT_TYPES.find((t) => t.id === ID);
const POLICY = ENTRY.policy;
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaPolicy = (tf, policy = POLICY) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const LABUBU = {
  marketCap: 20.66501337512112, firstPrice: 1.652874606651593e-05,
  currentPrice: 8.976799156189934e-06, earlyReturn: -45.68977513439324,
};

console.log('A. armHighHoldLaunchMcapDump 真值表');
check('A1 LABUBU 案源帧：首笔折算市值 38.05 BNB > 25 ∧ earlyReturn -45.69 < 0 → 命中', () => {
  const r = FP.armHighHoldLaunchMcapDump(LABUBU);
  assert.strictEqual(r.hit, true);
  assert.ok(Math.abs(r.launchMarketCapBnb - 38.04995) < 1e-3, String(r.launchMarketCapBnb));
  assert.strictEqual(r.earlyReturn, LABUBU.earlyReturn);
});
check('A2 边界：首笔折算市值严格 >25；早期收益严格 <0；恰线/反向均不命中', () => {
  // launchMcap = marketCap * firstPrice / currentPrice
  const mk = (launchMcap, earlyReturn = -1) => ({ marketCap: 20, firstPrice: launchMcap / 20, currentPrice: 1, earlyReturn });
  assert.strictEqual(FP.armHighHoldLaunchMcapDump(mk(25)).hit, false);
  assert.strictEqual(FP.armHighHoldLaunchMcapDump(mk(25.01)).hit, true);
  assert.strictEqual(FP.armHighHoldLaunchMcapDump(mk(40, 0)).hit, false);
  assert.strictEqual(FP.armHighHoldLaunchMcapDump(mk(40, 0.01)).hit, false);
  assert.strictEqual(FP.armHighHoldLaunchMcapDump(mk(40, -0.01)).hit, true);
});
check('A3 先涨后跌（首笔低、当前市值高）不误伤：首笔折算市值 ≤25 → 不命中', () => {
  // 例：首笔 8 BNB、涨到 20 BNB，即使当前较峰值回撤也不在首笔高市值口径内
  assert.strictEqual(FP.armHighHoldLaunchMcapDump({ marketCap: 20, firstPrice: 8, currentPrice: 20, earlyReturn: 150 }).hit, false);
});
check('A4 键缺席 / null / NaN / 非有限数 / 非正价格 → fail-open 不命中，读数 null', () => {
  const cases = [
    {}, null, undefined,
    { marketCap: 20, firstPrice: 1.5, currentPrice: 1 }, // 缺 earlyReturn
    { ...LABUBU, marketCap: null }, { ...LABUBU, firstPrice: null }, { ...LABUBU, currentPrice: null }, { ...LABUBU, earlyReturn: null },
    { ...LABUBU, marketCap: NaN }, { ...LABUBU, firstPrice: Infinity }, { ...LABUBU, currentPrice: 0 }, { ...LABUBU, firstPrice: -1 },
    { ...LABUBU, earlyReturn: NaN }, { ...LABUBU, earlyReturn: '0' },
  ];
  for (const tf of cases) {
    const r = FP.armHighHoldLaunchMcapDump(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
  }
  assert.strictEqual(FP.armHighHoldLaunchMcapDump({ ...LABUBU, marketCap: null }).launchMarketCapBnb, null);
  assert.strictEqual(FP.armHighHoldLaunchMcapDump({ ...LABUBU, earlyReturn: null }).earlyReturn, null);
});

console.log('B. 真 policy / 门层');
check('B1 HHR policy 末尾激活 high_hold_launch_mcap_dump；其余类型不激活', () => {
  const acts = POLICY.factorCheckArmActivate;
  assert.deepStrictEqual(acts.slice(-10), ['high_hold_gap90', ARM, 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low']);
  for (const tid of ['market_maker_regular_pit', 'mm_early_confirm', 'steady_trend_climb', 'normal', 'market_maker_rhythm_pit']) {
    const p = PTR.POINT_TYPES.find((t) => t.id === tid);
    assert.ok(!(p.policy.factorCheckArmActivate || []).includes(ARM), tid);
  }
});
check('B2 真 policy 经门层：命中拒 reason=high_hold_launch_mcap_dump；三元组全真；未命中放行', () => {
  const hit = viaPolicy(LABUBU);
  assert.deepStrictEqual([hit.pass, hit.reason], [false, ARM]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  const lowLaunch = viaPolicy({ marketCap: 20, firstPrice: 8, currentPrice: 20, earlyReturn: 150 });
  assert.deepStrictEqual([lowLaunch.pass, lowLaunch.reason], [true, null]);
  assert.deepStrictEqual(triple(lowLaunch), [false, true, false]);
  const aboveFirst = viaPolicy({ marketCap: 20, firstPrice: 1.5, currentPrice: 1, earlyReturn: 10 });
  assert.deepStrictEqual([aboveFirst.pass, aboveFirst.reason], [true, null]);
});
check('B3 非激活路径：无 armAllow 只展示不拦；HHR rawHits / arms 正确', () => {
  const r0 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: LABUBU });
  assert.deepStrictEqual([r0.pass, r0.reason], [true, null]);
  assert.deepStrictEqual(triple(r0), [true, false, false]);
  const hit = viaPolicy(LABUBU);
  assert.ok(hit.rawHits.includes(ARM) && hit.arms.includes(ARM));
});
check('B4 门行 label / line / value / 类别 entry；未命中展示 —', () => {
  const r = viaPolicy(LABUBU);
  const g = row(r);
  assert.strictEqual(g.category, 'entry');
  assert.strictEqual(g.label, '点位形态·首笔高市值回落');
  assert.ok(g.line.includes('marketCap×firstPrice/currentPrice > 25 BNB') && g.line.includes('earlyReturn < 0'), g.line);
  assert.ok(g.value.includes('38.05') && g.value.includes('-45.68977513439324'), g.value);
  const miss = viaPolicy({});
  assert.ok(row(miss).value.includes('—'));
});

console.log('C. 版本 / 注册 / 前端镜像 / 触发层零改动');
check('C1 版本 FP140 / PT280；常量 25 / 0；导出与注册末位', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.deepStrictEqual([FP.HIGH_HOLD_HIGH_LAUNCH_MIN_MCAP_BNB, FP.HIGH_HOLD_HIGH_LAUNCH_MAX_EARLY_RETURN_PCT], [25, 0]);
  assert.strictEqual(typeof FP.armHighHoldLaunchMcapDump, 'function');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(37))[0], ARM);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
});
check('C2 前端镜像 + 模板 ?v=497 + 源码锁（行展示/求值/导出/onlyHits/buildFactorGates）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'entry'`).test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('/static/js/experiment_signals.js?v=505'));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';") && fp.includes('T415 高点站住臂'));
  assert.ok(fp.includes("const highHoldLaunchMcapDump = evalArm('high_hold_launch_mcap_dump', () => armHighHoldLaunchMcapDump(opts.trendFactors || null));"));
  assert.ok(fp.includes('...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'high_hold_launch_mcap_dump', label: '点位形态·首笔高市值回落',"));
  assert.ok(fp.includes("high_hold_launch_mcap_dump: ['high_hold_launch_mcap_dump'],"));
  assert.ok(fp.includes("high_hold_launch_mcap_dump: 'entry',"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc));
  assert.ok(rsrc.includes("'high_hold_gap90', 'high_hold_launch_mcap_dump', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'],"));
  assert.ok(!ENTRY.condition.includes('firstPrice') && !ENTRY.condition.includes('earlyReturn'));
});

console.log(`\n_test_high_hold_launch_mcap_dump: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
