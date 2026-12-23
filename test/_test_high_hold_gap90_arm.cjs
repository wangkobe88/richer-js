#!/usr/bin/env node
// 单测：T405 高点站住臂·交易途中 90 秒空窗门 high_hold_gap90（FP140 / PT280）零 DB 零网络
//   - FA 新键 maxTickGapAfter20TradesSec：只统计「空窗开始前累计交易 >20 笔」的相邻有效 tick 间隔
//     （前 20 笔内空窗=前期薄盘豁免；恢复首笔 tick 时 state.tradeCount 已含当前笔 → 空窗前笔数 = tradeCount-1）
//   - 门臂判据：maxTickGapAfter20TradesSec > 90 ∧ famousLifetimeBuyBnb < 1.0（famous≥1.0 高热豁免；键缺席/非有限数 fail-open）
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const T0 = 1796500000000;
const ARM = 'high_hold_gap90';
const ID = 'high_hold_retail';
const POLICY = PTR.POINT_TYPES.find((t) => t.id === ID).policy;
const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
const mkTick = (addr, i, ts, { price = 1e-8, bnb = 0.2, w } = {}) => ({
  token_address: addr, trade_type: 'buy', trader_address: w || `0xw${i}`, sender_address: w || `0xw${i}`,
  price_bnb: price, bnb_amount: bnb, token_amount: price > 0 ? bnb / price : 0,
  block_number: 100 + i, log_index: 1, timestamp: ts, tx_hash: `0x${i}_${ts}`, price_outlier: false, platform: 'flap',
});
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

console.log('A. FA 新键 maxTickGapAfter20TradesSec 边界');
{
  const addr = '0xgap9000000000000000000000000000000000001';
  const fa = mkFA();
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'G90', platform: 'flap' });
  // 第 1~20 笔连续；第 21 笔前有 100s 空窗（空窗前累计 20 笔 → 前期豁免）
  for (let i = 1; i <= 20; i++) fa.processTick(mkTick(addr, i, T0 + i * 1000), { emitFactors: false });
  check('A1 前 20 笔内无空窗 → 键 null（fail-open）', () => {
    assert.strictEqual(fa.buildFactorMap(addr, T0 + 20000).maxTickGapAfter20TradesSec, null);
  });
  fa.processTick(mkTick(addr, 21, T0 + 20000 + 100000), { emitFactors: false }); // 空窗前恰 20 笔
  check('A2 空窗前累计 20 笔（≤20）的 100s 空窗 → 前期豁免，键仍 null', () => {
    const f = fa.buildFactorMap(addr, T0 + 120000);
    assert.strictEqual(f.maxTickGapSec, 100);
    assert.strictEqual(f.maxTickGapAfter20TradesSec, null);
  });
  fa.processTick(mkTick(addr, 22, T0 + 120000 + 100000), { emitFactors: false }); // 空窗前 21 笔；gap=100s
  check('A3 空窗前累计 21 笔（>20）的 100s 空窗 → 计入 100', () => {
    const f = fa.buildFactorMap(addr, T0 + 220000);
    assert.strictEqual(f.maxTickGapSec, 100);
    assert.strictEqual(f.maxTickGapAfter20TradesSec, 100);
  });
  fa.processTick(mkTick(addr, 23, T0 + 220000 + 50000), { emitFactors: false }); // 50s，小于 100 → 不覆盖
  check('A4 后续较短空窗不覆盖历史最大值；subset/trigger 路径同值', () => {
    const f = fa.buildFactorMap(addr, T0 + 270000);
    assert.strictEqual(f.maxTickGapAfter20TradesSec, 100);
    const sub = fa.buildTriggerFactorMap(addr, T0 + 270000, new Set(['maxTickGapAfter20TradesSec', 'maxTickGapSec']));
    assert.strictEqual(sub.maxTickGapAfter20TradesSec, 100);
    assert.strictEqual(sub.maxTickGapSec, 100);
  });
  const addr2 = '0xgap9010000000000000000000000000000000002';
  const fa2 = mkFA();
  fa2.registerToken(addr2, { createdAtMs: T0, totalSupply: 1e9, symbol: 'G91', platform: 'flap' });
  // 第 2 笔前 119s 大空窗（非常前期；空窗前仅 1 笔 → 豁免），之后 20+ 笔后 95s 空窗 → 取 95
  fa2.processTick(mkTick(addr2, 1, T0 + 1000), { emitFactors: false });
  fa2.processTick(mkTick(addr2, 2, T0 + 1000 + 119000), { emitFactors: false });
  for (let i = 3; i <= 22; i++) fa2.processTick(mkTick(addr2, i, T0 + 120000 + (i - 2) * 1000), { emitFactors: false });
  fa2.processTick(mkTick(addr2, 23, T0 + 140000 + 95000), { emitFactors: false });
  check('A5 早期 119s 空窗被排除，后期 95s 空窗取 95（不把前期空窗带进来）', () => {
    const f = fa2.buildFactorMap(addr2, T0 + 236000);
    assert.strictEqual(f.maxTickGapSec, 119);
    assert.strictEqual(f.maxTickGapAfter20TradesSec, 95);
  });
}

console.log('B. armHighHoldGap90 真值表');
check('B1 恰线：>90 严格大于；famous<1.0 才命中；返回读数', () => {
  assert.deepStrictEqual(FP.armHighHoldGap90({ maxTickGapAfter20TradesSec: 90, famousLifetimeBuyBnb: 0 }),
    { hit: false, maxTickGapAfter20TradesSec: 90, famousLifetimeBuyBnb: 0 });
  assert.deepStrictEqual(FP.armHighHoldGap90({ maxTickGapAfter20TradesSec: 90.01, famousLifetimeBuyBnb: 0 }),
    { hit: true, maxTickGapAfter20TradesSec: 90.01, famousLifetimeBuyBnb: 0 });
  assert.deepStrictEqual(FP.armHighHoldGap90({ maxTickGapAfter20TradesSec: 100, famousLifetimeBuyBnb: 0.999 }),
    { hit: true, maxTickGapAfter20TradesSec: 100, famousLifetimeBuyBnb: 0.999 });
  assert.deepStrictEqual(FP.armHighHoldGap90({ maxTickGapAfter20TradesSec: 100, famousLifetimeBuyBnb: 1.0 }),
    { hit: false, maxTickGapAfter20TradesSec: 100, famousLifetimeBuyBnb: 1.0 });
  assert.deepStrictEqual(FP.armHighHoldGap90({ maxTickGapAfter20TradesSec: 100, famousLifetimeBuyBnb: 2.44 }),
    { hit: false, maxTickGapAfter20TradesSec: 100, famousLifetimeBuyBnb: 2.44 });
});
check('B2 键缺席 / null / NaN / 非数 → fail-open 不命中，读数 null', () => {
  for (const tf of [{}, null, { maxTickGapAfter20TradesSec: null, famousLifetimeBuyBnb: 0 },
    { maxTickGapAfter20TradesSec: NaN, famousLifetimeBuyBnb: 0 }, { maxTickGapAfter20TradesSec: '100', famousLifetimeBuyBnb: 0 },
    { maxTickGapAfter20TradesSec: 100 }, { maxTickGapAfter20TradesSec: 100, famousLifetimeBuyBnb: null },
    { maxTickGapAfter20TradesSec: 100, famousLifetimeBuyBnb: NaN }, { maxTickGapAfter20TradesSec: 100, famousLifetimeBuyBnb: '0' }]) {
    const r = FP.armHighHoldGap90(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
  }
  assert.strictEqual(FP.armHighHoldGap90({ maxTickGapAfter20TradesSec: 100 }).famousLifetimeBuyBnb, null);
  assert.strictEqual(FP.armHighHoldGap90({ famousLifetimeBuyBnb: 0 }).maxTickGapAfter20TradesSec, null);
});
check('B3 两个示例票豁免形态：🧲 早期空窗键 null / ALM famous=2.44 → 均不命中；命中样例 gap112,famous0.5 → hit', () => {
  assert.strictEqual(FP.armHighHoldGap90({ maxTickGapAfter20TradesSec: null, famousLifetimeBuyBnb: 0.14 }).hit, false);
  assert.strictEqual(FP.armHighHoldGap90({ maxTickGapAfter20TradesSec: 112, famousLifetimeBuyBnb: 2.44 }).hit, false);
  assert.strictEqual(FP.armHighHoldGap90({ maxTickGapAfter20TradesSec: 112, famousLifetimeBuyBnb: 0.5 }).hit, true);
});

console.log('C. 真 policy / 门层');
check('C1 HHR policy 末尾激活 high_hold_gap90；其余类型不激活', () => {
  const acts = POLICY.factorCheckArmActivate;
  assert.strictEqual(acts[acts.length - 9], ARM);
  assert.strictEqual(acts[acts.length - 8], 'high_hold_launch_mcap_dump');
  assert.strictEqual(acts[acts.length - 7], 'high_hold_sell_tick_heavy');
  assert.strictEqual(acts[acts.length - 6], 'high_hold_act90_heavy');
  assert.strictEqual(acts[acts.length - 5], 'high_hold_anchor_whale_buy');
  assert.strictEqual(acts[acts.length - 4], 'high_hold_net_buy_negative');
  assert.strictEqual(acts[acts.length - 3], 'high_hold_sybil_cluster_overhang');
  assert.strictEqual(acts[acts.length - 2], 'high_hold_burst_wave_sell_heavy');
  assert.strictEqual(acts[acts.length - 1], 'high_hold_launch_big_buy_thin');
  for (const tid of ['market_maker_regular_pit', 'mm_early_confirm', 'steady_trend_climb', 'normal']) {
    const p = PTR.POINT_TYPES.find((t) => t.id === tid);
    assert.ok(!(p.policy.factorCheckArmActivate || []).includes(ARM), tid);
  }
});
check('C2 真 policy 经门层：命中拒 reason=high_hold_gap90；三元组全真；未命中放行；高热/前期豁免放行', () => {
  const hit = viaPolicy({ maxTickGapAfter20TradesSec: 112, famousLifetimeBuyBnb: 0.5 });
  assert.deepStrictEqual([hit.pass, hit.reason], [false, ARM]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  const miss = viaPolicy({ maxTickGapAfter20TradesSec: 89.9, famousLifetimeBuyBnb: 0.5 });
  assert.deepStrictEqual([miss.pass, miss.reason], [true, null]);
  assert.deepStrictEqual(triple(miss), [false, true, false]);
  const famEx = viaPolicy({ maxTickGapAfter20TradesSec: 112, famousLifetimeBuyBnb: 1.0 });
  assert.deepStrictEqual([famEx.pass, famEx.reason], [true, null]);
  assert.deepStrictEqual(triple(famEx), [false, true, false]);
  const earlyEx = viaPolicy({ maxTickGapAfter20TradesSec: null, famousLifetimeBuyBnb: 0.14 });
  assert.deepStrictEqual([earlyEx.pass, earlyEx.reason], [true, null]);
});
check('C3 非激活路径：无 armAllow 时只展示不拦；HHR rawHits / arms 正确', () => {
  const tf = { maxTickGapAfter20TradesSec: 112, famousLifetimeBuyBnb: 0.5 };
  const r0 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: tf });
  assert.deepStrictEqual([r0.pass, r0.reason], [true, null]);
  assert.deepStrictEqual(triple(r0), [true, false, false]);
  const hit = viaPolicy(tf);
  assert.ok(hit.rawHits.includes(ARM) && hit.arms.includes(ARM));
});
check('C4 门行 label / line / value / 类别 liquidity；未命中展示 —', () => {
  const r = viaPolicy({ maxTickGapAfter20TradesSec: 112, famousLifetimeBuyBnb: 0.5 });
  const g = row(r);
  assert.strictEqual(g.category, 'liquidity');
  assert.strictEqual(g.label, '流动性·交易途中90秒空窗');
  assert.ok(g.line.includes('maxTickGapAfter20TradesSec>90') && g.line.includes('famousLifetimeBuyBnb<1'), g.line);
  assert.ok(g.value.includes('112') && g.value.includes('0.5'), g.value);
  const miss = viaPolicy({});
  assert.ok(row(miss).value.includes('—'));
});

console.log('D. 版本 / 注册 / 前端镜像 / 触发层零改动');
check('D1 版本 FP140 / PT280；常量 90 / 20 / 1.0；导出与注册末位', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.deepStrictEqual([FP.HIGH_HOLD_GAP90_MIN_SEC, FP.HIGH_HOLD_GAP90_EARLY_TRADES, FP.HIGH_HOLD_GAP90_FAMOUS_MIN], [90, 20, 1.0]);
  assert.strictEqual(typeof FP.armHighHoldGap90, 'function');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(38))[0], ARM);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(37))[0], 'high_hold_launch_mcap_dump');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
});
check('D2 前端镜像 + 模板 ?v=497 + 源码锁（行展示/求值/导出/onlyHits/buildFactorGates）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'liquidity'`).test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('/static/js/experiment_signals.js?v=505'));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';") && fp.includes('T405 高点站住臂'));
  assert.ok(fp.includes("const highHoldGap90 = evalArm('high_hold_gap90', () => armHighHoldGap90(opts.trendFactors || null));"));
  assert.ok(fp.includes("...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];"));
  assert.ok(fp.includes('mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'high_hold_gap90', label: '流动性·交易途中90秒空窗',"));
  assert.ok(fp.includes("high_hold_gap90: ['high_hold_gap90'],"));
  assert.ok(fp.includes("high_hold_gap90: 'liquidity',"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc));
  const entry = PTR.POINT_TYPES.find((t) => t.id === ID);
  assert.ok(!entry.condition.includes('maxTickGapAfter20TradesSec') && !entry.condition.includes('famousLifetimeBuyBnb'));
  assert.ok(fp.includes('maxTickGapAfter20TradesSec>') && fp.includes('famousLifetimeBuyBnb<'));
});

console.log(`\n_test_high_hold_gap90_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
