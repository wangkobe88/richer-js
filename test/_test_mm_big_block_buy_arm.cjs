#!/usr/bin/env node
'use strict';
// T329：做市买点帧门·单块大买单拉盘臂 mm_big_block_buy（FP89 / PT178；T381 FP115 / PT225 阈值 1.3→1.35）零 DB 零网络单测
// 判据 = maxBlockBuyBnb >= 1.35（全史单区块买入总额最大值；T381 前 1.3）——一个块的大买单把价格顶上去、买点接在拉盘块顶部。
// 案源 MIEMIE 0x347076e4fb9b70d8106d8c8db1a2483341527777（回测 89d54bc2）：t+21s 块 139278142 买 1.3283 BNB
// （0x3aea946d 0.7343 + 两等额 0.2970）把价格从 1.25e-8 顶到 1.63e-8 → 2 秒后 fire +168.25% → 13 秒后 −55.3%。
// T381 案源 豹发 0xf8a022f54cae1ec1a64d2e79307501c2b2b87777（t380-w0）：创建块 139648760 两笔买 0.9984+0.3155=1.3139 →
//   原 1.3 线误命中（买点并非拉盘块顶部）；阈值 1.35 后 1.3139 放行、1.35 恰线仍拦。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const GL = require('../src/trading-engine/core/gate-layer.js');

const ARM = 'mm_big_block_buy';
const MM_ID = 'market_maker_regular_pit';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmBigBlockBuy;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const MM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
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
check('A1 版本 FP89 / PT178；常量 1.3；注册：显式激活臂集末位、门码 [本臂]、门码总数 60、类别=点位形态', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_BIG_BLOCK_BUY_MIN_BNB, 2.6);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 88);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(66))[0], ARM, '显式激活臂集倒数第五');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(65))[0], 'high_hold_mean180_premium', '显式激活臂集倒数第四（T317 续九）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(51))[0], 'mm_low_block_liquidity', '显式激活臂集末位（T357 mm_thin_main_blocks）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(66))[0], ARM, '门码表倒数第五');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(65))[0], 'high_hold_mean180_premium', '门码表倒数第四（T317 续九）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(51))[0], 'mm_low_block_liquidity', '门码表末位（T357 mm_thin_main_blocks）');
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('A2 恰线边界：2.6 → 命中；2.5999 → 不命中；旧案源 1.3283 / 1.3139 / 1.41 / 2.4 → 不命中（A1 K5 1.35→2.6）；2.7 → 命中', () => {
  assert.deepStrictEqual(arm({ maxBlockBuyBnb: 2.6 }), { hit: true, maxBlockBuyBnb: 2.6 });
  assert.strictEqual(arm({ maxBlockBuyBnb: 2.5999 }).hit, false);
  assert.strictEqual(arm({ maxBlockBuyBnb: 1.3283 }).hit, false, 'MIEMIE 旧案源 1.3283 < 2.6 放行');
  assert.strictEqual(arm({ maxBlockBuyBnb: 1.3139 }).hit, false, 'T381 豹发创建块 1.3139 < 2.6 放行');
  assert.strictEqual(arm({ maxBlockBuyBnb: 2.4 }).hit, false);
  assert.strictEqual(arm({ maxBlockBuyBnb: 1.41 }).hit, false);
  assert.strictEqual(arm({ maxBlockBuyBnb: 2.7 }).hit, true);
});
check('A3 缺证据 fail-open：null / undefined / NaN / 字符串 / ±Infinity / 无键 → 不命中且读数 null；0=有证据零值保留', () => {
  for (const tf of [null, undefined, {}, { maxBlockBuyBnb: null }, { maxBlockBuyBnb: NaN }, { maxBlockBuyBnb: '5' }, { maxBlockBuyBnb: Infinity }, { maxBlockBuyBnb: -Infinity }]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.maxBlockBuyBnb, null, JSON.stringify(tf));
  }
  assert.deepStrictEqual(arm({ maxBlockBuyBnb: 0 }), { hit: false, maxBlockBuyBnb: 0 });
});

console.log('B. 激活面 / 门层分派 / 确认帧补门跳过');
check('B1 激活面：仅普通做市币一个类型（13 条末位）；早买待确认不激活（10 条）；其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [MM_ID]);
  assert.strictEqual(MM_POLICY().length, 26);
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 14], ARM);
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 13], 'mm_first_block_pump_fade');
  const early = pol('mm_early_confirm');
  assert.ok(!(early.factorCheckArmActivate || []).includes(ARM));
  assert.strictEqual(early.factorCheckArmActivate.length, 31);
  for (const t of PTR.POINT_TYPES) {
    if (t.id === MM_ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('B2 确认帧补门跳过集合含本臂；stripConfirmGateSkipArms 剔除后普通 policy 其余 12 条保留且原对象不被改', () => {
  assert.deepStrictEqual([...FP.CONFIRM_GATE_SKIP_ARM_CODES], ['mm_multi_wallet_bundle', 'mm_exact_roundtrip', ARM, 'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);
  const p = pol(MM_ID);
  const stripped = FP.stripConfirmGateSkipArms(p);
  assert.notStrictEqual(stripped, p);
  assert.strictEqual(stripped.factorCheckArmActivate.length, 14);
  assert.ok(!stripped.factorCheckArmActivate.includes(ARM));
  assert.ok(p.factorCheckArmActivate.includes(ARM), '原 policy 不被原地修改');
});
check('B3 真门层分派（普通做市币真 policy）：2.6 → 拒 factor_gate_mm_big_block_buy、门行三元组全真；2.5999 / 键缺席 → 过且门行 [未命中, 激活, 不拦]', () => {
  const hit = viaReg(pol(MM_ID), { maxBlockBuyBnb: 2.6 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ maxBlockBuyBnb: 2.5999 }, {}]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B4 链序：更前臂同命中时领拒因=更前臂（mm_giant_buy_block 线 3 / mm_burst_then_dry 1.41+峰后<15），本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
  const giant = viaReg(pol(MM_ID), { maxBlockBuyBnb: 3.2 });
  assert.strictEqual(giant.reason, 'mm_giant_buy_block');
  assert.ok(giant.arms.includes(ARM));
  const burst = viaReg(pol(MM_ID), { maxBlockBuyBnb: 2.7, postPeakLiqPct: 5 });
  assert.strictEqual(burst.reason, 'mm_burst_then_dry');
  assert.ok(burst.arms.includes(ARM));
  const only = viaReg(pol(MM_ID), { maxBlockBuyBnb: 2.6, postPeakLiqPct: 27.51 });
  assert.strictEqual(only.reason, ARM);
});
check('B5 早买待确认真 policy：maxBlockBuyBnb=2.6 只算不激活不拦（本臂不在其清单；非 allow 显式臂不激活）', () => {
  const r = viaReg(pol('mm_early_confirm'), { maxBlockBuyBnb: 2.6 });
  assert.deepStrictEqual([r.pass, r.reason], [true, null]);
  assert.deepStrictEqual(triple(r), [true, false, false]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { maxBlockBuyBnb: 2.6 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (62)], 'high_hold_machine_net_buy');
  assert.strictEqual(ids[ids.length - (61)], 'mm_early_high_ath');
  assert.strictEqual(ids[ids.length - (63)], 'mm_famous_heavy');
  assert.strictEqual(ids[ids.length - (64)], 'mm_first_block_pump_fade');
  assert.strictEqual(ids[ids.length - (65)], 'high_hold_mean180_premium');
  assert.strictEqual(ids[ids.length - (66)], ARM);
  assert.strictEqual(ids[ids.length - (67)], 'mm_exact_roundtrip');
  const g = row(r);
  assert.strictEqual(g.label, '点位形态·单块大买单拉盘');
  assert.ok(g.value.includes('2.6B'), g.value);
  assert.ok(g.line.includes('maxBlockBuyBnb>=2.6B') && g.line.includes('单个区块内的买入总额') && g.line.includes('拉盘块顶部'), g.line);
  assert.strictEqual(g.category, 'entry');
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥464 + 主包不变（未把键写进触发条件）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_big_block_buy:\s*'entry'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 464, `模板版本 ${v}`);
  const mm = PTR.POINT_TYPES.find((t) => t.id === MM_ID);
  assert.ok(!mm.condition.includes('maxBlockBuyBnb'), '触发层条件不得包含 maxBlockBuyBnb');
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy 末位', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('T329 做市买点帧门·单块大买单拉盘臂 mm_big_block_buy'));
  assert.ok(fp.includes('const MM_BIG_BLOCK_BUY_MIN_BNB = 2.6;'));
  assert.ok(fp.includes('function armMmBigBlockBuy(tf)'));
  assert.ok(fp.includes("id: 'mm_big_block_buy', label: '点位形态·单块大买单拉盘',"));
  assert.ok(fp.includes("mm_big_block_buy: 'entry'") && fp.includes("mm_big_block_buy: ['mm_big_block_buy']"));
  assert.ok(fp.includes('...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmExactRoundtrip, mmBigBlockBuy, highHoldMean180Premium, mmFirstBlockPumpFade, mmFamousHeavy, highHoldMachineNetBuy, mmEarlyHighAth, mmEarlyLowExactSell, marketNewbornHot, highHoldThinRoundtrip, highHoldThinTurnover, highHoldMa60DeepFall, highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, holderTrendLoss'));
  assert.ok(fp.includes('MM_BIG_BLOCK_BUY_MIN_BNB, armMmBigBlockBuy,'));
  assert.ok(fp.includes("const CONFIRM_GATE_SKIP_ARM_CODES = new Set(['mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc) && /PT178=2026-12-16 T329/.test(rsrc));
  assert.strictEqual((rsrc.match(/'mm_big_block_buy'/g) || []).length, 1, '注册表带引号臂码恰 1 处（仅普通做市币清单）');
  assert.ok(rsrc.includes("'mm_multi_wallet_bundle', 'mm_exact_roundtrip', 'mm_big_block_buy', 'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"));
});

console.log(`\n_test_mm_big_block_buy_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
