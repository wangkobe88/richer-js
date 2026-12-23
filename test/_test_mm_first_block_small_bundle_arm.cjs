#!/usr/bin/env node
'use strict';
// T382 修订：强势做市币·首块多钱包超小额捆绑臂 mm_first_block_small_bundle（FP121 / PT231）零 DB 零网络单测
// 起因：用户看 t380 五窗 w0 票 QRT 0x2414ced6c862aca861292f8235cb99b5fa217777 信号页：「归类为强势做市币
//   有点扯淡，小额捆绑参与太多了，庄一看就没钱，这个代币的第一批购买还是小额」→ 裁定「感觉给强势币加个
//   因子门吧」；初版用首块每钱包买入额中位 <0.145，用户修订「其实不是中位，应该是就是最早的买入就是一批
//   捆绑超小钱包，它们的买入总额度足够大，而且又是捆绑超小额，就不行。中位数我怕一个大额混着两个超小额，
//   这样的情况其实问题不大的」。
// 判据 = launchFirstBlockWallets >= 4（首块 ≥4 钱包＝一批捆绑）
//   ∧ firstBlockBuyMaxWalletBnb <= 0.17（首块每个买入钱包都不超过 0.17 BNB＝全部超小额；最大值口径，一个大额
//     钱包混着两个超小额不误伤——OSKAK 首块 0.5+0.1156×2+0.129 不再被拦）
//   ∧ firstBlockBuyTotalBnb >= 0.49（这批小额捆绑的总额够大＝成规模批量小额扫单；Baa Tax 4×0.01 总 0.04 不拦）
//   任一键缺席/非有限数 fail-open 不命中。
// 五窗 t380 命中 QRT −0.052 / FLAPKI 0（t370 执行 −0.072）两票（均 ≤0）；t380 增量仅 QRT +0.052；0 赢家误伤。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const { PACK_DEFINITION: PACK } = require('../scripts/deploy-trading-strategy.cjs');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');

const ARM = 'mm_first_block_small_bundle';
const MM_ID = 'market_maker_rhythm_pit';
const K_TOTAL = 'firstBlockBuyTotalBnb';
const K_MAX = 'firstBlockBuyMaxWalletBnb';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmFirstBlockSmallBundle;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const RHYTHM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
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
check('A1 版本 FP121 / PT231；常量 4 / 0.17 / 0.49；注册：显式激活臂集末位、门码表末位、门码 [本臂]、类别=组织性', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS, 4);
  assert.strictEqual(FP.MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB, 0.17);
  assert.strictEqual(FP.MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB, 0.49);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(49))[0], ARM, '显式激活臂集倒数第二（T389 新臂末位）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(50))[0], 'mm_micro_bundle_streak');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(49))[0], ARM, '门码表倒数第二（T389 新臂末位）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(50))[0], 'mm_micro_bundle_streak');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 88);
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'organized');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '确认帧补门不涉及（仅强势做市币 policy 激活）');
});
check('A2 三键合取真值表：wallets>=4 ∧ max<=0.17 ∧ total>=0.49；恰线与边界；QRT/FLAPKI 命中、OSKAK(一大混两小) 与 Baa Tax(总额小) 及赢家边界不误伤', () => {
  const base = { launchFirstBlockWallets: 4, [K_MAX]: 0.17, [K_TOTAL]: 0.49 };
  assert.strictEqual(arm(base).hit, true, '三键恰线全命中（>=4 / <=0.17 / >=0.49）');
  assert.strictEqual(arm({ ...base, launchFirstBlockWallets: 3 }).hit, false, 'wallets<4 不命中');
  assert.strictEqual(arm({ ...base, [K_MAX]: 0.1701 }).hit, false, '最大额超 0.17 不命中');
  assert.strictEqual(arm({ ...base, [K_TOTAL]: 0.4899 }).hit, false, '总额不足 0.49 不命中');
  // 案源 QRT / FLAPKI：6 钱包总额 0.7132/0.7133 最大 0.1485
  assert.deepStrictEqual(arm({ launchFirstBlockWallets: 6, [K_MAX]: 0.1485, [K_TOTAL]: 0.7132 }),
    { hit: true, launchFirstBlockWallets: 6, firstBlockBuyMaxWalletBnb: 0.1485, firstBlockBuyTotalBnb: 0.7132 }, 'QRT 命中');
  assert.strictEqual(arm({ launchFirstBlockWallets: 6, [K_MAX]: 0.1485, [K_TOTAL]: 0.7133 }).hit, true, 'FLAPKI 命中');
  // 用户修订核心：一个大额混着两个超小额 → 最大额 0.5 不命中（OSKAK 首块 0.5+0.1156×2+0.129 总额 0.8603）
  assert.strictEqual(arm({ launchFirstBlockWallets: 4, [K_MAX]: 0.5, [K_TOTAL]: 0.8603 }).hit, false, 'OSKAK 一大混两超小豁免');
  // Baa Tax 4×0.01 总额 0.04 太小不命中
  assert.strictEqual(arm({ launchFirstBlockWallets: 4, [K_MAX]: 0.01, [K_TOTAL]: 0.04 }).hit, false, 'Baa Tax 总额过小不命中');
  // 边界与赢家：祥祥 4/0.1993/0.7911、波比 4/0.2074/0.5829、咪咪大王 4/0.2174/0.6129、Billy 5/0.3987/1.0428、CC 1/0.04/0.04、mehao 4/0.3235/1.214
  for (const [sym, n, max, total] of [
    ['祥祥美美善善', 4, 0.1993, 0.7911], ['波比', 4, 0.2074, 0.5829], ['咪咪大王', 4, 0.2174, 0.6129],
    ['Billy', 5, 0.3987, 1.0428], ['CC', 1, 0.04, 0.04], ['mehao', 4, 0.3235, 1.214],
    ['三阳开泰', 1, 0.1, 0.1], ['CZMONNY', 4, 0.25, 0.7252],
  ]) assert.strictEqual(arm({ launchFirstBlockWallets: n, [K_MAX]: max, [K_TOTAL]: total }).hit, false, `${sym} 不误伤`);
});
check('A3 缺证据 fail-open：任一键 null/undefined/NaN/字符串/±Infinity/缺键/空对象 → 不命中；脏键归一 null', () => {
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(arm(tf), { hit: false, launchFirstBlockWallets: null, firstBlockBuyMaxWalletBnb: null, firstBlockBuyTotalBnb: null });
  }
  assert.deepStrictEqual(arm({ launchFirstBlockWallets: 6, [K_MAX]: 0.1485 }),
    { hit: false, launchFirstBlockWallets: 6, firstBlockBuyMaxWalletBnb: 0.1485, firstBlockBuyTotalBnb: null });
  assert.deepStrictEqual(arm({ launchFirstBlockWallets: 6, [K_TOTAL]: 0.7132 }),
    { hit: false, launchFirstBlockWallets: 6, firstBlockBuyMaxWalletBnb: null, firstBlockBuyTotalBnb: 0.7132 });
  for (const tf of [
    { launchFirstBlockWallets: null, [K_MAX]: 0.1485, [K_TOTAL]: 0.7132 },
    { launchFirstBlockWallets: '6', [K_MAX]: 0.1485, [K_TOTAL]: 0.7132 },
    { launchFirstBlockWallets: NaN, [K_MAX]: 0.1485, [K_TOTAL]: 0.7132 },
    { launchFirstBlockWallets: 6, [K_MAX]: '0.1485', [K_TOTAL]: 0.7132 },
    { launchFirstBlockWallets: 6, [K_MAX]: NaN, [K_TOTAL]: 0.7132 },
    { launchFirstBlockWallets: 6, [K_MAX]: 0.1485, [K_TOTAL]: '0.7132' },
    { launchFirstBlockWallets: 6, [K_MAX]: 0.1485, [K_TOTAL]: Infinity },
  ]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    if (typeof tf.launchFirstBlockWallets !== 'number' || !Number.isFinite(tf.launchFirstBlockWallets)) assert.strictEqual(r.launchFirstBlockWallets, null);
    if (typeof tf[K_MAX] !== 'number' || !Number.isFinite(tf[K_MAX])) assert.strictEqual(r.firstBlockBuyMaxWalletBnb, null);
    if (typeof tf[K_TOTAL] !== 'number' || !Number.isFinite(tf[K_TOTAL])) assert.strictEqual(r.firstBlockBuyTotalBnb, null);
  }
});

console.log('B. 激活面 / 门层分派 / 链序');
check('B1 激活面：强势做市币 + 低位做市币（T409 同组臂；2 条：mm_micro_bundle_streak → 本臂末位）；普通做市币 / 早买确认 / 后段做市等其余类型一律不含本臂', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [MM_ID, 'market_maker_low_pit']);
  assert.deepStrictEqual(RHYTHM_POLICY(), ['mm_micro_bundle_streak', ARM, 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks']);
  const rhythm = PTR.POINT_TYPES.find((t) => t.id === MM_ID);
  assert.strictEqual(rhythm.policy.factorCheckArms, 'skip');
  for (const t of PTR.POINT_TYPES) {
    if (t.id === MM_ID || t.id === 'market_maker_low_pit') continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('B2 真门层分派（强势做市币）：QRT 形状 → 拒 factor_gate_mm_first_block_small_bundle、门行三元组全真；OSKAK/赢家边界/键缺席 → 过且门行 [未命中, 激活, 不拦]', () => {
  const hit = viaReg(pol(MM_ID), { launchFirstBlockWallets: 6, [K_MAX]: 0.1485, [K_TOTAL]: 0.7132 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [
    { launchFirstBlockWallets: 4, [K_MAX]: 0.5, [K_TOTAL]: 0.8603 },      // OSKAK 一大混两超小
    { launchFirstBlockWallets: 4, [K_MAX]: 0.01, [K_TOTAL]: 0.04 },       // Baa Tax 总额小
    { launchFirstBlockWallets: 4, [K_MAX]: 0.1993, [K_TOTAL]: 0.7911 },   // 祥祥边界
    { launchFirstBlockWallets: 6, [K_MAX]: 0.1485, [K_TOTAL]: 0.4899 },   // 总额线下侧
    {},
  ]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B3 链序：与 T383 mm_micro_bundle_streak 同命中时领拒因=更前的 mm_micro_bundle_streak；仅本臂命中时本臂领拒', () => {
  const qrt = { launchFirstBlockWallets: 6, [K_MAX]: 0.1485, [K_TOTAL]: 0.7132 };
  const both = viaReg(pol(MM_ID), { ...qrt, microBundleBlockStreak: 4 });
  assert.strictEqual(both.reason, 'mm_micro_bundle_streak');
  assert.ok(both.arms.includes(ARM));
  const only = viaReg(pol(MM_ID), { ...qrt, microBundleBlockStreak: 1 });
  assert.strictEqual(only.reason, ARM);
  assert.deepStrictEqual(only.arms, [ARM]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { launchFirstBlockWallets: 6, [K_MAX]: 0.1485, [K_TOTAL]: 0.7132 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (49)], ARM);
  assert.strictEqual(ids[ids.length - (50)], 'mm_micro_bundle_streak');
  const g = row(r);
  assert.strictEqual(g.label, '组织性·首块多钱包超小额捆绑');
  assert.ok(g.value.includes('6') && g.value.includes('0.7132B') && g.value.includes('0.1485B'), g.value);
  assert.ok(g.line.includes('launchFirstBlockWallets >= 4') && g.line.includes('firstBlockBuyMaxWalletBnb <= 0.17B') && g.line.includes('firstBlockBuyTotalBnb >= 0.49B') && g.line.includes('强势做市币'), g.line);
  assert.strictEqual(g.category, 'organized');
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥481 + 强势做市币分类条件 / 主包 P20 条件不含新键（不改分类）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_first_block_small_bundle:\s*'organized'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 481, `模板版本 ${v}`);
  const rhythm = PTR.POINT_TYPES.find((t) => t.id === MM_ID);
  assert.ok(!rhythm.condition.includes(K_TOTAL) && !rhythm.condition.includes(K_MAX) && !rhythm.condition.includes('launchFirstBlockWallets'), '分类条件不改');
  const p20 = PACK.buyLegs.find((l) => l.priority === 20);
  assert.ok(p20 && !p20.condition.includes(K_TOTAL) && !p20.condition.includes(K_MAX), '主包 P20 条件不改');
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy / 类别映射', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';") && fp.includes('T382 修订 强势做市币·首块多钱包超小额捆绑臂 mm_first_block_small_bundle'));
  assert.ok(fp.includes('const MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS = 4;')
    && fp.includes('const MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB = 0.17;')
    && fp.includes('const MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB = 0.49;'));
  assert.ok(fp.includes('function armMmFirstBlockSmallBundle(tf)'));
  const armSrc = fp.slice(fp.indexOf('function armMmFirstBlockSmallBundle(tf)'), fp.indexOf('\n}', fp.indexOf('function armMmFirstBlockSmallBundle(tf)')) + 2);
  assert.ok(armSrc.includes('n >= MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS')
    && armSrc.includes('maxW <= MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB')
    && armSrc.includes('total >= MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB'));
  assert.ok(!armSrc.includes('Median') && !armSrc.includes('中位'), '臂函数不含中位口径');
  assert.ok(fp.includes("id: 'mm_first_block_small_bundle', label: '组织性·首块多钱包超小额捆绑',"));
  assert.ok(fp.includes("mm_first_block_small_bundle: 'organized'") && fp.includes("mm_first_block_small_bundle: ['mm_first_block_small_bundle']"));
  assert.ok(fp.includes('...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes('MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_WALLETS, MM_FIRST_BLOCK_SMALL_BUNDLE_MAX_WALLET_BNB, MM_FIRST_BLOCK_SMALL_BUNDLE_MIN_TOTAL_BNB, armMmFirstBlockSmallBundle,'));
  assert.ok(fp.includes('MM_UNIFORM_BUY_AMOUNT_MAX_CORE_RATIO, MM_UNIFORM_BUY_AMOUNT_MIN_CORE_COUNT, armMmUniformBuyAmount,'));
  assert.ok(fp.includes("'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);"), '显式激活臂集末位');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc) && /PT231=2026-12-18 T382 修订/.test(rsrc) && /PT230=2026-12-18 T372 撤回/.test(rsrc));
  assert.strictEqual((rsrc.match(/'mm_first_block_small_bundle'/g) || []).length, 2, '注册表带引号臂码恰 2 处（强势做市币 + 低位做市币清单）');
  assert.ok(rsrc.includes("factorCheckArmActivate: ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks'],"));
  const fa = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes(`${K_TOTAL}: _firstBlockBuyTotalBnb,`) && fa.includes(`${K_MAX}: _firstBlockBuyMaxWalletBnb,`), 'FA 两个新键普通键（无展开）');
  assert.ok(fa.includes("if (_need('firstBlockBuyTotalBnb'))") && fa.includes("if (_need('firstBlockBuyMaxWalletBnb'))"));
  assert.ok(!fa.includes('firstBlockBuyPerWalletMedianBnb'), '旧中位键已移除');
  const fb = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'), 'utf8');
  assert.ok(fb.includes(`${K_TOTAL}: factorResults.${K_TOTAL} ?? null,`) && fb.includes(`${K_MAX}: factorResults.${K_MAX} ?? null,`), 'FactorBuilder 白名单透传');
});

console.log('D. 真 FA 端到端（首块总额 / 首块单钱包最大额 / launchFirstBlockWallets 接线）');
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const T0 = 1700000000000;
function mkFA() { return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger); }
function tick(addr, { type = 'buy', blk, li = 1, ts, bnb = 0.1, w = '0xw1' } = {}) {
  return { token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8, block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme' };
}
function feed(firstBlockWallets, extraBuys = []) {
  const fa = mkFA(); const addr = '0x' + 'cd'.repeat(20);
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FB', platform: 'fourmeme' });
  const rows = [];
  let li = 1;
  for (const [w, bnb] of firstBlockWallets) rows.push(tick(addr, { blk: 100, li: li++, ts: T0 + 500, bnb, w }));
  let blk = 101;
  for (const [w, bnb] of extraBuys) rows.push(tick(addr, { blk: blk++, li: 1, ts: T0 + 1500 + (blk - 101) * 450, bnb, w }));
  for (const r of rows) fa.processTick(r, { emitFactors: false });
  return fa.buildFactorMap(addr, T0 + 10000);
}
check('D1 真 FA：QRT 案源首块 6 钱包 [0.04,0.1188,0.1188,0.1386,0.1485,0.1485] → total 0.7132 / max 0.1485 / wallets 6 → 命中；后续大买单不改首块读数', () => {
  const tf = feed([['0xdev', 0.04], ['0x1', 0.1188], ['0x2', 0.1188], ['0x3', 0.1386], ['0x4', 0.1485], ['0x5', 0.1485]], [['0xbig', 1.5], ['0xbig2', 0.8]]);
  assert.strictEqual(tf[K_TOTAL], 0.7132);
  assert.strictEqual(tf[K_MAX], 0.1485);
  assert.strictEqual(tf.launchFirstBlockWallets, 6);
  assert.deepStrictEqual(arm(tf), { hit: true, launchFirstBlockWallets: 6, firstBlockBuyMaxWalletBnb: 0.1485, firstBlockBuyTotalBnb: 0.7132 });
  const r = viaReg(pol(MM_ID), tf);
  assert.deepStrictEqual([r.pass, r.reason, r.arms], [false, ARM, [ARM]]);
});
check('D2 真 FA（用户修订核心）：一个大额混两个超小额 → max 0.5 不命中；总额小的 4×0.01 不命中；4×0.17 恰线命中', () => {
  const mixed = feed([['0xa', 0.02], ['0xb', 0.02], ['0xc', 0.5], ['0xd', 0.02]]);
  assert.strictEqual(mixed[K_TOTAL], 0.56);
  assert.strictEqual(mixed[K_MAX], 0.5);
  assert.strictEqual(mixed.launchFirstBlockWallets, 4);
  assert.strictEqual(arm(mixed).hit, false, '一大混两超小不误伤');
  const tiny = feed([['0xa', 0.01], ['0xb', 0.01], ['0xc', 0.01], ['0xd', 0.01]]);
  assert.strictEqual(tiny[K_TOTAL], 0.04);
  assert.strictEqual(tiny[K_MAX], 0.01);
  assert.strictEqual(arm(tiny).hit, false, '总额太小不命中');
  const edge = feed([['0xa', 0.17], ['0xb', 0.17], ['0xc', 0.17], ['0xd', 0.17]]);
  assert.strictEqual(edge[K_TOTAL], 0.68);
  assert.strictEqual(edge[K_MAX], 0.17);
  assert.strictEqual(edge.launchFirstBlockWallets, 4);
  assert.strictEqual(arm(edge).hit, true, 'max=0.17 / total=0.68 恰线命中');
});
check('D3 真 FA：抛尘首块（3 个足额 + 尘额）→ launchFirstBlockWallets=3<4 不命中；无首块买入 → 两键 null 不命中', () => {
  const tf = feed([['0xs1', 0.2], ['0xs2', 0.25], ['0xs3', 0.3], ['0xd1', 0.001], ['0xd2', 0.001]]);
  assert.strictEqual(tf.launchFirstBlockWallets, 3, '尘线钱包不算 sized');
  assert.strictEqual(tf[K_MAX], 0.3, '最大额仍是 0.3（含全部买入钱包）');
  assert.strictEqual(arm(tf).hit, false, 'wallets<4 不命中');
  const empty = mkFA();
  const addr = '0x' + 'ce'.repeat(20);
  empty.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'fourmeme' });
  const e = empty.buildFactorMap(addr, T0 + 1000);
  assert.strictEqual(e[K_TOTAL], null);
  assert.strictEqual(e[K_MAX], null);
  assert.strictEqual(arm(e).hit, false);
});
check('D4 键探针 / FactorBuilder：getFactorKeys 含两新键；FactorBuilder 透传；旧中位键不再发射', () => {
  const fa = mkFA();
  const keys = fa.getFactorKeys();
  assert.ok(keys.has(K_TOTAL) && keys.has(K_MAX), 'getFactorKeys 自动收键');
  assert.ok(!keys.has('firstBlockBuyPerWalletMedianBnb'), '旧中位键已移除');
  assert.strictEqual(buildFactorValuesForTimeSeries({ [K_TOTAL]: 0.7132 })[K_TOTAL], 0.7132);
  assert.strictEqual(buildFactorValuesForTimeSeries({ [K_MAX]: 0.1485 })[K_MAX], 0.1485);
  assert.ok(buildFactorValuesForTimeSeries({})[K_TOTAL] == null);
  assert.ok(buildFactorValuesForTimeSeries({})[K_MAX] == null);
});

console.log(`\n_test_mm_first_block_small_bundle_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
