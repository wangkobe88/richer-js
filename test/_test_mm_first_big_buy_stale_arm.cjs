#!/usr/bin/env node
'use strict';
// T402 续五：首个大买入块距今过久臂 mm_first_big_buy_stale（FP140 / PT280）零 DB 零网络单测
// 判据 = FA 新键 tokenAgeSecSinceFirstBigBuy08 > 20（B0=0.8 首个大买入块首笔 tick 至今 >20s → 拒；
//   ≤20s 放行；键缺席 / null / 非有限数 fail-open；仅 mm_early_confirm policy 激活）
// 静态依据：T400 五窗 mm_early_confirm（age>=4 ∧ actTotalBnb>=2.1）189 回合，>20s 命中 1 回合
//   （全世界都是中国的 38s，胜 0 / ROI −3.40%）→ 叠加续四块数门后保留 145 回合胜 38.6% / ROI 18.04%。
//   用户先提 <=18，随后修订「bigAgeSec <= 20 吧，怕误伤」（保留 BPrice 12s / 温暖小羊 17s / 熊走 19s / SATS 19s）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FA = require('../src/services/FourMemeFactorAggregator.js');

const ARM = 'mm_first_big_buy_stale';
const BLOCKS_ARM = 'mm_first_big_buy_blocks';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
const KEY = 'tokenAgeSecSinceFirstBigBuy08';
const LINE = 20;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmFirstBigBuyStale;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const EARLY_POLICY = () => pol(EARLY_ID).factorCheckArmActivate;
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), {
  armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf,
});
const viaArm = (tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 版本 FP140 / PT280；常量 20；注册：显式激活臂集末位、门码 [本臂]、类别=点位形态', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC, LINE);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(47))[0], ARM, '显式激活臂集末位');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(47))[0], ARM, '门码表末位');
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('A2 真值表：20.01 命中；恰线 20 不命中；12/17/19 等偏弱票放行；≤0 / 0 不命中', () => {
  assert.deepStrictEqual(arm({ [KEY]: 20.01 }), { hit: true, [KEY]: 20.01 });
  assert.strictEqual(arm({ [KEY]: 38 }).hit, true);
  assert.deepStrictEqual(arm({ [KEY]: 20 }), { hit: false, [KEY]: 20 });
  for (const v of [0, 12, 15, 17, 19, 19.99]) assert.strictEqual(arm({ [KEY]: v }).hit, false, String(v));
});
check('A3 键缺席 / null / 非有限数 / 字符串 → fail-open 不命中且读数 null', () => {
  for (const tf of [null, undefined, {}, { [KEY]: null }]) {
    assert.deepStrictEqual(arm(tf), { hit: false, [KEY]: null });
  }
  for (const bad of [NaN, Infinity, -Infinity, '38', true, {}]) {
    assert.deepStrictEqual(arm({ [KEY]: bad }), { hit: false, [KEY]: null });
  }
});

console.log('B. 激活面 / 门层分派');
check('B1 激活面=仅 mm_early_confirm（早买清单末位本臂，续四 mm_first_big_buy_blocks 倒数第二，续三 post_peak 倒数第三）；其它类型不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [EARLY_ID], 'PT322：卖点早买空 FP 臂不激活本臂');
  assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, []);
  assert.strictEqual(EARLY_POLICY().length, 34);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 17], ARM, '早买待确认清单倒数第三');
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 18], BLOCKS_ARM, '倒数第四=续四');
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 19], 'mm_post_peak_dry', '倒数第五=续三');
  assert.ok(!pol(MM_ID).factorCheckArmActivate.includes(ARM), '普通做市币不激活');
  assert.ok(!pol('market_maker_late_pit').factorCheckArmActivate.includes(ARM), '后段做市不激活');
  assert.ok(!pol('market_maker_rhythm_pit').factorCheckArmActivate.includes(ARM), '强势做市不激活');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '不在确认帧补门跳过集');
});
check('B2 真门层分派（早买真 policy）：38s → 拒 factor_gate_mm_first_big_buy_stale 三元组全真；20 / 12 / 17 / 键缺席 → 过 [未命中,激活,不拦]', () => {
  const hit = viaReg(pol(EARLY_ID), { [KEY]: 38 });
  assert.strictEqual(hit.pass, false);
  assert.strictEqual(hit.reason, ARM);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  for (const tf of [{ [KEY]: 20 }, { [KEY]: 12 }, { [KEY]: 17 }, {}, { [KEY]: null }]) {
    const r = viaReg(pol(EARLY_ID), tf);
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
    assert.ok(!r.arms.includes(ARM));
    assert.deepStrictEqual(triple(r), [false, true, false]);
  }
});
check('B3 普通做市币真 policy 不激活：命中帧只展示不拦；与续四块数门同命中时链序在前=续四 blocks 领拒', () => {
  const r = viaReg(pol(MM_ID), { [KEY]: 38 });
  assert.strictEqual(r.pass, true);
  assert.deepStrictEqual(triple(r), [true, false, false]);
  const both = viaReg(pol(EARLY_ID), { [KEY]: 38, tradedBlkCountSinceFirstBigBuy05: 4 });
  assert.strictEqual(both.pass, false);
  assert.strictEqual(both.reason, BLOCKS_ARM, '链序：续四 blocks 先于续五 stale');
  assert.deepStrictEqual(triple(both, BLOCKS_ARM), [true, true, true]);
  assert.deepStrictEqual(triple(both, ARM), [true, true, true]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行 label / value / line / 类别；键缺席值如实「—」', () => {
  const r = viaReg(pol(EARLY_ID), { [KEY]: 38 });
  const g = row(r);
  assert.strictEqual(g.label, '点位形态·首个大买入块距今过久');
  assert.ok(g.value.includes('38s'), g.value);
  assert.ok(g.line.includes('tokenAgeSecSinceFirstBigBuy08 > 20') && g.line.includes('≤20s'), g.line);
  assert.ok(g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.category, 'entry');
  assert.strictEqual(g.source, 'gate');
  const none = viaReg(pol(EARLY_ID), {});
  assert.strictEqual(row(none).value, '首大买入(0.8B)距今 —');
});
check('C2 信号页镜像 + 模板版本 ≥489 + 源码锁（版本/常量/臂函数/门行/onlyHits/buildFactorGates/导出/注册表/FactorBuilder 已有键）', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
  assert.ok(fp.includes('const MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC = 20;'));
  assert.ok(fp.includes('function armMmFirstBigBuyStale(tf)'));
  assert.ok(fp.includes("id: 'mm_first_big_buy_stale'"));
  assert.ok(fp.includes("const mmFirstBigBuyStaleCode = mmFirstBigBuyStale.hit ? ['mm_first_big_buy_stale'] : [];"));
  assert.ok(fp.includes('...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes('MM_FIRST_BIG_BUY_STALE_MAX_AGE_SEC, armMmFirstBigBuyStale,'));
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT323';"));
  assert.ok(rsrc.includes("'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"), '注册表早买清单末位');  assert.ok(/mm_first_big_buy_stale:\s*'entry'/.test(js));
  const v = Number(/experiment_signals\.js\?v=(\d+)/.exec(html)[1]);
  assert.ok(v >= 491, `模板版本 ${v}`);
});

console.log('D. 真 FA 端到端（tokenAgeSecSinceFirstBigBuy08 锚定 / 恰线 / null fail-open）');
const T0 = 1797600000000, ADDR = '0xfbbs000000000000000000000000000000000001';
function mkTick(sec, blk, li, type, bnb, price, sender) {
  return {
    token_address: ADDR, trade_type: type, trader_address: sender, sender_address: sender,
    price_bnb: price, bnb_amount: bnb, token_amount: bnb / price,
    block_number: blk, log_index: li, timestamp: T0 + sec * 1000,
    tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
function mkFA() {
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FBS', platform: 'fourmeme' });
  return fa;
}
check('D1 真 FA：块 100 买入 0.8B 为 08 锚；now=+20s → age=20 放行；+20.1s → age=20.1 命中；+38s → 命中', () => {
  const fa = mkFA();
  fa.processTick(mkTick(0, 100, 1, 'buy', 0.8, 1e-8, '0xa'), {});
  fa.processTick(mkTick(1, 101, 1, 'buy', 0.1, 1e-8, '0xb'), {});
  const f20 = fa.buildFactorMap(ADDR, T0 + 20000);
  assert.strictEqual(f20[KEY], 20);
  assert.strictEqual(arm(f20).hit, false);
  const f201 = fa.buildFactorMap(ADDR, T0 + 20100);
  assert.ok(Math.abs(f201[KEY] - 20.1) < 1e-9, `实际 ${f201[KEY]}`);
  assert.strictEqual(arm(f201).hit, true);
  const f38 = fa.buildFactorMap(ADDR, T0 + 38000);
  assert.strictEqual(f38[KEY], 38);
  const r = viaArm(f38);
  assert.strictEqual(r.reason, ARM);
  assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('D2 真 FA：无 ≥0.8B 大买入块 → 键 null → fail-open；仅 0.5B 块不设 08 锚', () => {
  const fa = mkFA();
  fa.processTick(mkTick(0, 200, 1, 'buy', 0.79, 1e-8, '0xa'), {});
  fa.processTick(mkTick(1, 201, 1, 'buy', 0.1, 1e-8, '0xb'), {});
  const f = fa.buildFactorMap(ADDR, T0 + 38000);
  assert.strictEqual(f[KEY], null);
  assert.deepStrictEqual(arm(f), { hit: false, [KEY]: null });
  const r = viaArm(f);
  assert.strictEqual(r.pass, true);
  assert.deepStrictEqual(triple(r), [false, true, false]);
});

console.log(`\n_test_mm_first_big_buy_stale_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
