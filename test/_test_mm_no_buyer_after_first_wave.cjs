#!/usr/bin/env node
'use strict';
// T393：做市买点帧门·首时点大买入后无像样买家臂 mm_no_buyer_after_first_wave（FP140 / PT280）零 DB 零网络单测
// 判据 = FA 新键两键合取（fire 因子表透传零取数）：
//   launchFirstSecondBuyBnb >= 1.47（首时点买入额：首块所在 block_time 秒内同秒块的买入 BNB 合计 ——「首block太大」）
//   ∧ launchPostFirstSecondMaxWalletBuyBnb < 0.21（首时点外最大单钱包买入额：首买块不在首时点块集合内的钱包
//     出生窗累计买入额最大值 <0.21 BNB ——「首波之后没有像样买家、只剩小额捆绑」）
// 案源（t384-w0 e10cc5f9 票 Catfooding 0xc42514cb4e444ec8133ef994a210cdffaa377777，mm_early_confirm 早买
// 09:56:52.85Z / 票龄 5.85s / 0.2 BNB / 买后 2.15s noBuyExit −14.8%）：
//   首时点 09:56:47 两块 7 户共 2.4942 BNB（blk 139661119 4 户 1.2914：0.1642/0.2278/0.3493/0.5501 +
//   blk 139661120 3 户 1.2028：0.5/0.3514/0.3514）；其后 139661129/130/131 全为 GMGN 主路由 0x1de460f3 小额钱包
//   （9 户 1.07B，最大 0x12494f19 0.1571 BNB），无 ≥0.19 像样买家。
// 五窗静态（t384 五窗 329 票 / t387 五窗 332 票 mm_early_confirm 已执行票级 pnl）：命中 8/9 票 2 胜净 −0.176/−0.198 B，
// 最大赢家 +0.011 B；激活方=仅 mm_early_confirm（普通做市币/后段/强势做市 0 命中）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator.js');

const ARM = 'mm_no_buyer_after_first_wave';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
const K_FIRST = 'launchFirstSecondBuyBnb';
const K_POST = 'launchPostFirstSecondMaxWalletBuyBnb';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmNoBuyerAfterFirstWave;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const MM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
const EARLY_POLICY = () => pol(EARLY_ID).factorCheckArmActivate;
function cleanSnapshot() {
  return {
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
  };
}
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 版本 FP140 / PT280；常量 1.47 / 0.21；注册：显式激活臂集、门码 [本臂]、类别=参与结构', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_NO_BUYER_AFTER_FIRST_WAVE_MIN_FIRST_SECOND_BNB, 1.47);
  assert.strictEqual(FP.MM_NO_BUYER_AFTER_FIRST_WAVE_MAX_FOLLOWUP_WALLET_BNB, 0.21);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(51))[0], ARM, '显式激活臂集倒数第二（T395 近期单块急拉臂在其后）');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(51))[0], ARM, '门码表倒数第二（T395 近期单块急拉臂在其后）');
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('A2 真值表：案源值 (2.4942, 0.1571) 命中；恰线 1.47 命中 / 1.4699 不命中；0.21 不命中 / 0.2099 命中', () => {
  assert.deepStrictEqual(arm({ [K_FIRST]: 2.4942, [K_POST]: 0.1571 }), { hit: true, firstSecondBuyBnb: 2.4942, postFirstSecondMaxWalletBuyBnb: 0.1571 });
  assert.strictEqual(arm({ [K_FIRST]: 1.47, [K_POST]: 0.2099 }).hit, true);
  assert.strictEqual(arm({ [K_FIRST]: 1.4699, [K_POST]: 0.1571 }).hit, false);
  assert.strictEqual(arm({ [K_FIRST]: 2.4942, [K_POST]: 0.21 }).hit, false);
  assert.strictEqual(arm({ [K_FIRST]: 2.4942, [K_POST]: 0.2101 }).hit, false);
});
check('A3 键缺席 / null / 非有限数 → fail-open 不命中（读数 null）', () => {
  for (const tf of [null, undefined, {}, { [K_FIRST]: 2.49 }, { [K_POST]: 0.1 }]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, false);
  }
  for (const bad of [NaN, Infinity, -Infinity, '2.5', null]) {
    assert.strictEqual(arm({ [K_FIRST]: bad, [K_POST]: 0.1 }).hit, false);
    assert.strictEqual(arm({ [K_FIRST]: 2.5, [K_POST]: bad }).hit, false);
  }
});

console.log('B. 激活面 / 门层分派');
check('B1 激活面=仅 mm_early_confirm（早买待确认清单末位本臂）；普通做市币/后段/强势做市/其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [EARLY_ID], 'PT322：卖点早买空 FP 臂不激活本臂');
  assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, []);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 20], ARM, '早买待确认清单倒数第五');
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 19], 'mm_post_peak_dry', '早买待确认清单倒数第三=mm_post_peak_dry');
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 18], 'mm_first_big_buy_blocks', '早买待确认清单倒数第二=mm_first_big_buy_blocks');
  assert.ok(!MM_POLICY().includes(ARM), '普通做市币不激活');
  assert.ok(!pol('market_maker_late_pit').factorCheckArmActivate.includes(ARM), '后段做市不激活');
  assert.ok(!pol('market_maker_rhythm_pit').factorCheckArmActivate.includes(ARM), '强势做市不激活');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '不在确认帧补门跳过集（早买帧专属臂、只挂 early policy）');
});
check('B2 真门层分派（早买待确认真 policy）：案源因子 → 拒 factor_gate_mm_no_buyer_after_first_wave、门行三元组全真；非命中 / 键缺席 → 过且 [未命中, 激活, 不拦]', () => {
  const hit = viaReg(pol(EARLY_ID), { [K_FIRST]: 2.4942, [K_POST]: 0.1571 });
  assert.strictEqual(hit.pass, false);
  assert.strictEqual(hit.reason, ARM);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  const miss = viaReg(pol(EARLY_ID), { [K_FIRST]: 2.4942, [K_POST]: 0.2214 });
  assert.deepStrictEqual([miss.pass, miss.arms.includes(ARM)], [true, false]);
  assert.deepStrictEqual(triple(miss), [false, true, false]);
  const none = viaReg(pol(EARLY_ID), {});
  assert.strictEqual(none.pass, true);
  assert.deepStrictEqual(triple(none), [false, true, false]);
});
check('B3 普通做市币真 policy 不激活本臂：命中帧只展示不拦（pass=true、arms 不含）', () => {
  const r = viaReg(pol(MM_ID), { [K_FIRST]: 2.4942, [K_POST]: 0.1571 });
  assert.strictEqual(r.pass, true);
  assert.ok(!r.arms.includes(ARM));
  assert.deepStrictEqual(triple(r), [true, false, false]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行 label / value / line / 类别；键缺席值如实「—」', () => {
  const r = viaReg(pol(EARLY_ID), { [K_FIRST]: 2.4942, [K_POST]: 0.1571 });
  const g = row(r);
  assert.strictEqual(g.label, '参与结构·首时点大买入后无像样买家');
  assert.ok(g.value.includes('2.4942B') && g.value.includes('0.1571B'), g.value);
  assert.ok(g.line.includes('launchFirstSecondBuyBnb >= 1.47') && g.line.includes('launchPostFirstSecondMaxWalletBuyBnb < 0.21'), g.line);
  assert.strictEqual(g.category, 'participation');
  assert.strictEqual(g.source, 'gate');
  const none = viaReg(pol(EARLY_ID), {});
  assert.strictEqual(row(none).value, '首时点买入额 —｜首时点外最大单钱包 —');
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥484 + 主包触发条件不含新键', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(/mm_no_buyer_after_first_wave:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(/experiment_signals\.js\?v=(\d+)/.test(html));
  const v = Number(/experiment_signals\.js\?v=(\d+)/.exec(html)[1]);
  assert.ok(v >= 485, `模板版本 ${v}`);
  const strategies = fs.readFileSync(path.join(ROOT, 'src/strategies/StrategyEngine.js'), 'utf8');
  assert.ok(!strategies.includes(K_FIRST) && !strategies.includes(K_POST), '主包触发条件不引用新键');
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy / FA 新键接线 / FactorBuilder', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  const fa = fs.readFileSync(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'), 'utf8');
  const fb = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'), 'utf8');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
  assert.ok(fp.includes('const MM_NO_BUYER_AFTER_FIRST_WAVE_MIN_FIRST_SECOND_BNB = 1.47;'));
  assert.ok(fp.includes('const MM_NO_BUYER_AFTER_FIRST_WAVE_MAX_FOLLOWUP_WALLET_BNB = 0.21;'));
  assert.ok(fp.includes('function armMmNoBuyerAfterFirstWave(tf)'));
  assert.ok(fp.includes("id: 'mm_no_buyer_after_first_wave'"));
  assert.ok(fp.includes("const mmNoBuyerAfterFirstWaveCode = mmNoBuyerAfterFirstWave.hit ? ['mm_no_buyer_after_first_wave'] : [];"));
  assert.ok(fp.includes('...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes('MM_NO_BUYER_AFTER_FIRST_WAVE_MIN_FIRST_SECOND_BNB, MM_NO_BUYER_AFTER_FIRST_WAVE_MAX_FOLLOWUP_WALLET_BNB, armMmNoBuyerAfterFirstWave,'));
  assert.ok(rsrc.includes("'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"), '注册表早买清单末位');  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT323';"));
  assert.ok(fa.includes("'launchFirstSecondBuyBnb',\n    'launchPostFirstSecondMaxWalletBuyBnb',"));
  assert.ok(fa.includes('launchFirstSecondBuyBnb: parseFloat(firstSecondBuyBnb.toFixed(4)),'));
  assert.ok(fa.includes('launchPostFirstSecondMaxWalletBuyBnb: parseFloat(postFirstSecondMaxWalletBnb.toFixed(4)),'));
  assert.ok(fa.includes('launchFirstSecondBuyBnb: launch.launchFirstSecondBuyBnb,'));
  assert.ok(fa.includes('launchPostFirstSecondMaxWalletBuyBnb: launch.launchPostFirstSecondMaxWalletBuyBnb,'));
  assert.ok(fb.includes('launchFirstSecondBuyBnb: factorResults.launchFirstSecondBuyBnb ?? null,'));
  assert.ok(fb.includes('launchPostFirstSecondMaxWalletBuyBnb: factorResults.launchPostFirstSecondMaxWalletBuyBnb ?? null,'));
});

console.log('D. 真 FA 端到端（案源 Catfooding 17 笔真实形状）');
function mkCaseTicks(ADDR, T0) {
  const mk = (li, blk, w, amt, ts, trader) => ({
    token_address: ADDR, trade_type: 'buy', trader_address: trader || w, sender_address: w,
    price_bnb: 1e-8, price_usd: 5e-6, bnb_amount: amt, token_amount: amt / 1e-8,
    block_number: blk, timestamp: ts, tx_hash: '0xt' + li, log_index: li,
  });
  const rows = [];
  let li = 0;
  // 09:56:47 首时点两块（同秒）：119 4 户 1.2914 + 120 3 户 1.2028 = 2.4942
  for (const [w, a] of [['w119a', 0.1642], ['w119b', 0.2278], ['w119c', 0.3493], ['w119d', 0.5501]]) rows.push(mk(li++, 139661119, w, a, T0));
  rows.push(mk(li++, 139661120, 'w120a', 0.5000, T0, 'r68e4'));
  rows.push(mk(li++, 139661120, 'w120b', 0.3514, T0));
  rows.push(mk(li++, 139661120, 'w120c', 0.3514, T0));
  // 09:56:51 两个 GMGN 路由小额钱包
  rows.push(mk(li++, 139661129, 'w129a', 0.1201, T0 + 4000, 'r1de4'));
  rows.push(mk(li++, 139661129, 'w129b', 0.1571, T0 + 4000, 'r1de4'));
  // 09:56:52 一个 0.03 + 7 个 GMGN 路由小额钱包
  rows.push(mk(li++, 139661130, 'w130a', 0.0300, T0 + 5000, 'r722c'));
  for (const [w, a] of [['w131a', 0.1195], ['w131b', 0.1090], ['w131c', 0.1071], ['w131d', 0.1221], ['w131e', 0.1162], ['w131f', 0.1018], ['w131g', 0.1164]]) {
    rows.push(mk(li++, 139661131, w, a, T0 + 5000, 'r1de4'));
  }
  return rows;
}
check('D1 ★案源真形状端到端：同秒两块 2.4942B + 后续最大单钱包 0.1571B → 两新键精确 + 早买真 policy 拒本臂', () => {
  const T0 = 1797415007000;
  const ADDR = '0xcase393';
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'CATF', creatorAddress: null });
  for (const r of mkCaseTicks(ADDR, T0)) fa.processTick(r, {});
  const tf = fa.buildFactorMap(ADDR, T0 + 5850);
  assert.strictEqual(tf[K_FIRST], 2.4942);
  assert.strictEqual(tf[K_POST], 0.1571);
  assert.strictEqual(arm(tf).hit, true);
  const r = viaReg(pol(EARLY_ID), tf);
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('D2 首时点口径=首块所在 block_time 秒（差 <1000ms 的同秒块并入）：秒外块不计入首时点买入额、其钱包计入「首时点外」', () => {
  const T0 = 1797415007000;
  const ADDR = '0xcase393b';
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'CATB', creatorAddress: null });
  const mk = (li, blk, w, amt, ts) => ({ token_address: ADDR, trade_type: 'buy', trader_address: w, sender_address: w,
    price_bnb: 1e-8, price_usd: 5e-6, bnb_amount: amt, token_amount: amt / 1e-8,
    block_number: blk, timestamp: ts, tx_hash: '0xt' + li, log_index: li });
  // 首块 1.3（ts=T0）→ 首时点只 1.3；下一块 ts=T0+1000（非同一秒）0.5 的钱包进首时点外最大单钱包 0.5
  fa.processTick(mk(0, 100, 'a', 1.3, T0), {});
  fa.processTick(mk(1, 101, 'b', 0.5, T0 + 1000), {});
  const tf = fa.buildFactorMap(ADDR, T0 + 2000);
  assert.strictEqual(tf[K_FIRST], 1.3);
  assert.strictEqual(tf[K_POST], 0.5);
  assert.strictEqual(arm(tf).hit, false);
});
check('D3 首时点外存在 ≥0.21 像样买家 → 不命中（首时点大但后续有正常买家放行）', () => {
  const T0 = 1797415007000;
  const ADDR = '0xcase393c';
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'CATC', creatorAddress: null });
  const mk = (li, blk, w, amt, ts) => ({ token_address: ADDR, trade_type: 'buy', trader_address: w, sender_address: w,
    price_bnb: 1e-8, price_usd: 5e-6, bnb_amount: amt, token_amount: amt / 1e-8,
    block_number: blk, timestamp: ts, tx_hash: '0xt' + li, log_index: li });
  fa.processTick(mk(0, 200, 'a', 1.6, T0), {});
  fa.processTick(mk(1, 200, 'b', 1.0, T0), {});
  fa.processTick(mk(2, 210, 'big', 0.25, T0 + 4000), {});
  const tf = fa.buildFactorMap(ADDR, T0 + 5000);
  assert.strictEqual(tf[K_FIRST], 2.6);
  assert.strictEqual(tf[K_POST], 0.25);
  assert.strictEqual(arm(tf).hit, false);
});
check('D4 首时点不够大 → 不命中（1.47 线）；首波外钱包累计跨块合并取最大', () => {
  const T0 = 1797415007000;
  const ADDR = '0xcase393d';
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'CATD', creatorAddress: null });
  const mk = (li, blk, w, amt, ts) => ({ token_address: ADDR, trade_type: 'buy', trader_address: w, sender_address: w,
    price_bnb: 1e-8, price_usd: 5e-6, bnb_amount: amt, token_amount: amt / 1e-8,
    block_number: blk, timestamp: ts, tx_hash: '0xt' + li, log_index: li });
  fa.processTick(mk(0, 300, 'a', 0.9, T0), {});
  fa.processTick(mk(1, 300, 'b', 0.5, T0), {}); // 首时点 1.4 < 1.47
  fa.processTick(mk(2, 310, 'c', 0.12, T0 + 4000), {});
  fa.processTick(mk(3, 311, 'c', 0.10, T0 + 5000), {}); // 同钱包跨块 0.22 ≥ 0.21
  const tf = fa.buildFactorMap(ADDR, T0 + 6000);
  assert.strictEqual(tf[K_FIRST], 1.4);
  assert.strictEqual(tf[K_POST], 0.22);
  assert.strictEqual(arm(tf).hit, false);
});

console.log(`\n_test_mm_no_buyer_after_first_wave: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
