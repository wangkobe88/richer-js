#!/usr/bin/env node
'use strict';
// T395：做市买点帧门·近期单块急拉臂 mm_recent_block_rise（FP140 / PT280）零 DB 零网络单测
// 起因：用户看 t384-w0 e10cc5f9 票 叠甲狗 0x0a3f50caba9ed0f705e49d00708bf4e998b87777 信号页：
//   「一个超大 block 拉盘上来，我记得也是要控的呀」→ 读 ticks：块 139854458（10:07:22）单块买入 2.5437B /
//   3 钱包（前块 10:06:41 后断档 41s），较上一块收盘 +74.03%；买点 10:07:50 距该块 28.3s 追高，19.7s 后
//   做市破位 −13.8% 卖出。
// 判据 = FA 新键 recentMaxBlockRisePct >= 40（买点前 30s 内已结算块的最大单块收盘涨幅 %；全史最大
//   maxBlockRisePct 仅展示）；缺证据 fail-open；显式激活臂，仅后段做市（market_maker_late_pit 与其未激活
//   sibling late_pit_shakeout_reclaim）激活。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');

const ARM = 'mm_recent_block_rise';
const K_RECENT = 'recentMaxBlockRisePct';
const K_ALL = 'maxBlockRisePct';
const MM_LATE = ['late_pit_shakeout_reclaim', 'market_maker_late_pit'];
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmRecentBlockRise;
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
const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
const mkTick = (addr, { type = 'buy', blk, li = 1, ts, price, bnb = 0.2, w = '0xw1', outlier = false, platform = 'flap' } = {}) => ({
  token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: price,
  bnb_amount: bnb, token_amount: price > 0 ? bnb / price : 0, block_number: blk, log_index: li,
  timestamp: ts, tx_hash: `0x${blk}_${li}_${ts}_${w}`, price_outlier: outlier, platform,
});
const T0 = 1796500000000;

console.log('A. 判据真值表 + 常量 + 注册');
check('A1 版本 FP140 / PT280；常量 30 / 40；注册：显式激活臂集末位、门码 [本臂]、类别=点位形态、导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_RECENT_BLOCK_RISE_WINDOW_SEC, 30);
  assert.strictEqual(FP.MM_RECENT_BLOCK_RISE_MIN_PCT, 40);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(51))[0], ARM, '显式激活臂集末位');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(51))[0], ARM, '门码表末位');
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '未加入确认帧补门跳过（仅后段做市激活）');
});
check('A2 真值表：recent>=40 命中（恰线 40 命中）；39.99 不命中；全史键不单独触发；缺证据 fail-open', () => {
  assert.strictEqual(arm({ [K_RECENT]: 40, [K_ALL]: 40 }).hit, true);
  assert.strictEqual(arm({ [K_RECENT]: 74.03, [K_ALL]: 74.03 }).hit, true);
  assert.strictEqual(arm({ [K_RECENT]: 39.99, [K_ALL]: 120 }).hit, false, '近期不到线不命中（全史再大也不单独触发）');
  assert.strictEqual(arm({ [K_RECENT]: 40 }).hit, true);
  assert.strictEqual(arm({ [K_RECENT]: 40.45 }).hit, true);
  assert.strictEqual(arm({ [K_ALL]: 74.03 }).hit, false, '只有全史键不命中（缺近期窗证据 fail-open）');
  for (const tf of [null, undefined, {}, { [K_RECENT]: null }, { [K_RECENT]: NaN }, { [K_RECENT]: '50' }, { [K_RECENT]: Infinity }]) {
    assert.strictEqual(arm(tf).hit, false, JSON.stringify(tf));
  }
  assert.deepStrictEqual(arm({ [K_RECENT]: 40, [K_ALL]: 55 }), { hit: true, recentMaxBlockRisePct: 40, maxBlockRisePct: 55 });
  assert.deepStrictEqual(arm({}), { hit: false, recentMaxBlockRisePct: null, maxBlockRisePct: null });
});

console.log('B. FA 块涨幅链 / 近期窗 / 案源反证');
check('B1 FA 重放：相邻可靠价块收盘涨幅 + 近 30s 窗边界（恰 30s 计入、30.001s 失效）+ 全史锁存保留', () => {
  const fa = mkFA();
  const a = '0xt395blockrise';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'BR', platform: 'flap' });
  fa.processTick(mkTick(a, { blk: 100, ts: T0, price: 1e-9 }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 101, ts: T0 + 1000, price: 1.5e-9 }), { emitFactors: false });
  // 块 102 首 tick 在 T0+5000 到达 → 结算块 101：+50%（settle ts = T0+5000）
  fa.processTick(mkTick(a, { blk: 102, ts: T0 + 5000, price: 2.4e-9 }), { emitFactors: false });
  let f = fa.buildFactorMap(a, T0 + 5000);
  assert.strictEqual(f[K_ALL], 50);
  assert.strictEqual(f[K_RECENT], 50);
  f = fa.buildFactorMap(a, T0 + 5000 + 29999);
  assert.strictEqual(f[K_RECENT], 50, '29.999s 仍在窗内');
  f = fa.buildFactorMap(a, T0 + 5000 + 30000);
  assert.strictEqual(f[K_RECENT], 50, '恰 30.000s 计入（闭区间）');
  f = fa.buildFactorMap(a, T0 + 5000 + 30001);
  assert.strictEqual(f[K_RECENT], null, '30.001s 出窗 → null fail-open');
  assert.strictEqual(f[K_ALL], 50, '全史键锁存不回退');
  assert.strictEqual(arm(f).hit, false);
  // 块 104 首可靠 tick 结算块 102：(2.4-1.5)/1.5=60% → 全史 max 60
  // 中间块 103 只有尘 tick（bnb 0.001 < 0.002）不进可靠价块链
  fa.processTick(mkTick(a, { blk: 103, ts: T0 + 8000, price: 9e-9, bnb: 0.001 }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 104, ts: T0 + 12000, price: 2.5e-9 }), { emitFactors: false });
  f = fa.buildFactorMap(a, T0 + 12000);
  assert.strictEqual(f[K_RECENT], 60);
  assert.strictEqual(f[K_ALL], 60);
  // 退块/回退 tick 被块单调 guard 忽略；下跌块不写涨幅环但推进前收（后续涨幅相对上一收盘）
  fa.processTick(mkTick(a, { blk: 103, ts: T0 + 13000, price: 99e-9 }), { emitFactors: false });
  assert.strictEqual(fa.buildFactorMap(a, T0 + 13000)[K_RECENT], 60, '迟到小块号 tick 不改写');
  fa.processTick(mkTick(a, { blk: 105, ts: T0 + 14000, price: 1e-9 }), { emitFactors: false }); // 结算块104：−60%（负不记）
  f = fa.buildFactorMap(a, T0 + 15000);
  assert.strictEqual(f[K_ALL], 60, '负涨幅不改全史最大');
  assert.strictEqual(f[K_RECENT], 60, '负涨幅不入近窗环（窗口内仍有块102的 +60%）');
});
check('B2 案源反证（叠甲狗）：前收 7.128e-9 → 块收 1.2405e-8 ≈ +74.03%；fire 距结算 28.3s 命中；30.4s 豁免', () => {
  const fa = mkFA();
  const a = '0x0a3f50caba9ed0f705e49d00708bf4e998b87777';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: '叠甲狗', platform: 'flap' });
  fa.processTick(mkTick(a, { blk: 139854368, ts: T0, price: 7.128e-9 }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 139854458, ts: T0 + 41000, price: 8.139e-9 }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 139854458, li: 2, ts: T0 + 41000, price: 1.2405e-8 }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 139854459, ts: T0 + 41000, price: 1.398e-8 }), { emitFactors: false }); // 结算 139854458
  const fHit = fa.buildFactorMap(a, T0 + 41000 + 28300);
  assert.ok(Math.abs(fHit[K_ALL] - 74.03) < 0.05, `maxBlockRisePct=${fHit[K_ALL]}`);
  assert.ok(Math.abs(fHit[K_RECENT] - 74.03) < 0.05);
  assert.strictEqual(arm(fHit).hit, true, 'fire 距结算 28.3s → 命中');
  const fLate = fa.buildFactorMap(a, T0 + 41000 + 30400);
  assert.strictEqual(fLate[K_RECENT], null, 'fire 距结算 30.4s → 出窗 fail-open');
  assert.strictEqual(arm(fLate).hit, false);
});
check('B3 FA 键登记 + FactorBuilder trendFactors 透传两键 + 触发层 condition 不含新键', () => {
  const fa = mkFA();
  const keys = new Set(fa.getFactorKeys());
  assert.ok(keys.has(K_ALL) && keys.has(K_RECENT), 'getFactorKeys 收录两键');
  const fb = buildFactorValuesForTimeSeries({ [K_ALL]: 74.03, [K_RECENT]: 40.5 });
  assert.strictEqual(fb[K_ALL], 74.03);
  assert.strictEqual(fb[K_RECENT], 40.5);
  assert.strictEqual(buildFactorValuesForTimeSeries({})[K_RECENT], null);
  for (const id of ['market_maker_late_pit', 'late_pit_shakeout_reclaim']) {
    const cond = PTR.POINT_TYPES.find((t) => t.id === id).condition;
    assert.ok(!cond.includes(K_RECENT) && !cond.includes(K_ALL), `${id} 触发层条件不含新键`);
  }
});

console.log('C. 激活面 / 门层分派 / 链序');
check('C1 激活面=仅后段做市（late_pit_shakeout_reclaim + market_maker_late_pit）；其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, MM_LATE);
  assert.strictEqual(pol('late_pit_shakeout_reclaim').factorCheckArmActivate.slice(-2)[0], ARM, 'late_pit_shakeout_reclaim 清单倒数第二');
  assert.strictEqual(pol('market_maker_late_pit').factorCheckArmActivate.slice(-6)[0], ARM, 'market_maker_late_pit 清单倒数第四（P-20261224-1510 末位追加）');
  assert.deepStrictEqual(pol('market_maker_late_pit').factorCheckArmActivate,
    ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', ARM, 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_late_famous_follow_crowd']);
  assert.strictEqual(pol('market_maker_regular_pit').factorCheckArmActivate.length, 28);
  assert.strictEqual(pol('mm_early_confirm').factorCheckArmActivate.length, 35);
  for (const t of PTR.POINT_TYPES) {
    if (MM_LATE.includes(t.id)) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('C2 真门层分派（后段做市 policy）：命中 → 拒；未命中/键缺席 → 过；普通做市币 policy 不激活本臂', () => {
  const lp = pol('market_maker_late_pit');
  const hit = viaReg(lp, { [K_RECENT]: 74.03, [K_ALL]: 74.03 });
  assert.deepStrictEqual([hit.pass, hit.reason], [false, ARM]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ [K_RECENT]: 39.99 }, { [K_ALL]: 80 }, {}]) {
    const ok = viaReg(lp, tf);
    // 37 等其它臂不命中（cleanSnapshot 全放行）→ 应过
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
  // 普通做市币 policy 不含本臂：同帧不拦（同命中时只展示）
  const rp = viaReg(pol('market_maker_regular_pit'), { [K_RECENT]: 74.03, [K_ALL]: 74.03 });
  assert.strictEqual(rp.pass, true);
  assert.strictEqual(rp.reason, null);
  assert.deepStrictEqual(triple(rp), [true, false, false], 'hit 原始命中展示 / activated=false / blocked=false');
});
check('C3 链序：末位追加——mm_dev_partial_sell 同命中时前臂领拒；仅本臂命中时本臂领拒', () => {
  const lp = pol('market_maker_late_pit');
  const both = viaReg(lp, { devSelfBuySupplyPct: 11.23, devHoldSupplyPct: 6.06, [K_RECENT]: 74.03 });
  assert.strictEqual(both.reason, 'mm_dev_partial_sell');
  assert.ok(both.arms.includes(ARM) && both.arms.includes('mm_dev_partial_sell'));
  const only = viaReg(lp, { devSelfBuySupplyPct: 11.23, devHoldSupplyPct: 9, [K_RECENT]: 74.03 });
  assert.strictEqual(only.reason, ARM);
  assert.deepStrictEqual(only.arms, [ARM]);
});

console.log('D. 门行展示 / 镜像 / 接线源码锁');
check('D1 门行末位=本臂：label / value / line / 类别 / 命中；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [K_RECENT]: 74.03, [K_ALL]: 88.85 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (50)], ARM);
  const g = row(r);
  assert.strictEqual(g.label, '点位形态·近期单块急拉');
  assert.ok(g.value.includes('74.03%') && g.value.includes('88.85%'), g.value);
  assert.ok(g.line.includes('recentMaxBlockRisePct >= 40') && g.line.includes('30s') && g.line.includes('market_maker_late_pit'), g.line);
  assert.strictEqual(g.category, 'entry');
  assert.strictEqual(g.hit, true);
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('D2 信号页类别镜像对锁 + 模板版本 ≥486', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_recent_block_rise:\s*'entry'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 486, `模板版本 ${v}`);
});
check('D3 接线源码锁：FP 常量/臂函数/门行/类别/门码/onlyHits/buildFactorGates/导出；FA 常量/状态/写点/读点；注册表恰 2 处', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('function armMmRecentBlockRise(tf)'));
  assert.ok(fp.includes('const MM_RECENT_BLOCK_RISE_WINDOW_SEC = 30;') && fp.includes('const MM_RECENT_BLOCK_RISE_MIN_PCT = 40;'));
  assert.ok(fp.includes("id: 'mm_recent_block_rise', label: '点位形态·近期单块急拉',"));
  assert.ok(fp.includes("mm_recent_block_rise: 'entry'") && fp.includes("mm_recent_block_rise: ['mm_recent_block_rise']"));
  assert.ok(fp.includes('...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes('MM_RECENT_BLOCK_RISE_WINDOW_SEC, MM_RECENT_BLOCK_RISE_MIN_PCT, armMmRecentBlockRise,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.strictEqual((rsrc.match(/'mm_recent_block_rise'/g) || []).length, 2, '注册表带引号臂码恰 2 处（后段做市 + 洗盘收复候选）');
  assert.ok(rsrc.includes("factorCheckArmActivate: ['mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low'],"));
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc));
  const fa = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes('const BLOCK_RISE_RECENT_WINDOW_MS = 30000;'));
  assert.ok(fa.includes('_maxBlockRisePct: null') && fa.includes('_blockRiseRing: []'));
  assert.ok(fa.includes('maxBlockRisePct: state._maxBlockRisePct != null') && fa.includes('recentMaxBlockRisePct: (() => {'));
  assert.ok(fa.includes('state._blockRiseRing.push({ ts, pct: _blockRise })'));
  const fb = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'), 'utf8');
  assert.ok(fb.includes('maxBlockRisePct: factorResults.maxBlockRisePct ?? null') && fb.includes('recentMaxBlockRisePct: factorResults.recentMaxBlockRisePct ?? null'));
});

console.log(`\n_test_mm_recent_block_rise: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
