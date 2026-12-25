#!/usr/bin/env node
'use strict';
// T375：做市买点帧门·低单块成交额弱庄臂 mm_low_block_liquidity（FP115 / PT225）零 DB 零网络单测
// 起因：用户看 T370 五窗 w0 实验 7217c324 票 GOAT `0xd4d84cc3ac6887550d8d9ad8a2bd40c1dfc27777`
//   信号页：「块数偏多，单块交易额平均有点小……感觉是弱庄，不倾向买」——P26 普通做市币买点
//   07:52:39.2Z 成交（age 22.2s / tradedBlkCount 32 / blockLiquidityMedBnb 0.1989 / 每块均额 0.26 BNB），
//   11 秒后被下跌止损 B 以 −33.12%（−0.0662 B）清仓。
// 判据 = FA 既有键 blockLiquidityMedBnb <= 0.22（有交易块成交额中位；块数多而单块额度小 = 零散小单
//   慢磨弱庄）；键缺席 / 非有限数 fail-open 不命中。
// 豁免 = buyCountRatioPct >= 73.9 ∧ bigBuyersCount >= 8（用户「有几个是被零散小钱包给稀释了，但是实际上
//   活跃度极高，看看如何豁免」+「一个思路是豁免大户参与」→ 买笔占比高=买盘主导、卖压轻、零散小钱包买单
//   活跃 ∧ 0.19B 级累计大户买家 ≥8 在场；任一豁免键缺席/非有限数 → 豁免不成立照常拦 fail-closed，同
//   mm_pure_pair_share 豁免约定）。
// 五窗静态（T370 基线 w0~w4，普通做市币已成交 139 回合）：裸命中 med<=0.22 共 30 回合 6 胜净 −0.286 B；
//   加豁免后留 3 个亏票（皇/Zazu/夯），被拦 21 回合 0 胜净 −0.613 B / ROI −14.6% 逐窗全负；6 赢家全豁免
//   （BINYA / NONSTOP / 羊眉吐气 / 破烂青蛙 / 白雪公猪 / 小吉白）；GOAT 66.13% / 16 大户 → 不达豁免被拦。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FA = require('../src/services/FourMemeFactorAggregator.js');

const ARM = 'mm_low_block_liquidity';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmLowBlockLiquidity;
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
check('A1 版本 FP114 / PT224；常量 0.22 / 73.9 / 8；注册：显式激活臂集末位、门码表末位、门码 [本臂]、类别=活跃度流动性、确认帧补门跳过', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB, 0.22);
  assert.strictEqual(FP.MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BUY_COUNT_RATIO_PCT, 73.9);
  assert.strictEqual(FP.MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS, 8);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(51))[0], ARM, '显式激活臂集倒数第四（T383/T382/T389 新臂）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(48))[0], 'mm_uniform_buy_amount');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(52))[0], 'mm_tail_quiet');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(51))[0], ARM, '门码表倒数第四（T383/T382/T389 新臂）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(48))[0], 'mm_uniform_buy_amount');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(52))[0], 'mm_tail_quiet');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 88);
  assert.strictEqual(FP.factorGateCategory(ARM), 'liquidity');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'liquidity');
  assert.ok(FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '确认帧补门跳过（仅普通做市币激活，早买确认帧不误拦）');
  const stripped = FP.stripConfirmGateSkipArms(pol(MM_ID));
  assert.ok(!stripped.factorCheckArmActivate.includes(ARM), '确认帧补门剔除本臂');
  assert.ok(pol(MM_ID).factorCheckArmActivate.includes(ARM), '普通买点帧 policy 原样保留');
});
check('A2 合取真值表：blockLiquidityMedBnb<=0.22 命中；豁免 buyCountRatioPct>=73.9 ∧ bigBuyersCount>=8 才免；恰线边界与案源帧', () => {
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.22 }).hit, true, '恰线命中（无豁免键 → 照拦）');
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.2201 }).hit, false, '线上侧不命中');
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.1989, buyCountRatioPct: 66.13, bigBuyersCount: 16 }).hit, true, '案源 GOAT（买笔占比 66.13 不达豁免）');
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.1989, buyCountRatioPct: 66.13, bigBuyersCount: 16 }).exempt, false);
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.22, buyCountRatioPct: 73.9, bigBuyersCount: 8 }).hit, false, '三键恰线全中 → 豁免');
  assert.deepStrictEqual(arm({ blockLiquidityMedBnb: 0.22, buyCountRatioPct: 73.9, bigBuyersCount: 8 }),
    { hit: false, blockLiquidityMedBnb: 0.22, buyCountRatioPct: 73.9, bigBuyersCount: 8, exempt: true, exemptBy: 'active_buy_big_buyer' });
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.21, buyCountRatioPct: 73.89, bigBuyersCount: 20 }).hit, true, '买笔占比差 0.01 不豁免');
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.21, buyCountRatioPct: 90, bigBuyersCount: 7.99 }).hit, true, '大户差 0.01 不豁免');
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.21, buyCountRatioPct: 90, bigBuyersCount: 7 }).hit, true, '大户不足不豁免');
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.23, buyCountRatioPct: 90, bigBuyersCount: 20 }).hit, false, '线上侧不命中（不因豁免而命中）');
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.23, buyCountRatioPct: 90, bigBuyersCount: 20 }).exempt, false, '未命中不标豁免');
  // 六张低块额赢家：全部命中豁免线（用户「有几个是被零散小钱包给稀释了」）
  for (const [sym, med, bcr, big] of [
    ['BINYA', 0.198, 73.91, 13], ['NONSTOP', 0.1699, 74.0, 10], ['羊眉吐气', 0.2172, 75.36, 20],
    ['破烂青蛙', 0.1972, 75.0, 8], ['白雪公猪', 0.1975, 75.86, 9], ['小吉白', 0.1801, 82.35, 9],
  ]) {
    const r = arm({ blockLiquidityMedBnb: med, buyCountRatioPct: bcr, bigBuyersCount: big });
    assert.strictEqual(r.hit, false, `${sym} 应豁免`);
    assert.strictEqual(r.exempt, true, `${sym} exempt=true`);
  }
  // 裸命中不含豁免键的 30 回合里被拦的典型票（买笔占比 / 大户不足）
  assert.strictEqual(arm({ blockLiquidityMedBnb: 0.2026, buyCountRatioPct: 58.47, bigBuyersCount: 16 }).hit, true, 'Catfooding 买笔占比低 → 拦');
});
check('A3 缺证据 fail-open：blockLiquidityMedBnb / 豁免键 null / undefined / NaN / 字符串 / ±Infinity / 无键 → 不命中或豁免不成立（照常拦）', () => {
  for (const tf of [null, undefined, {}, { blockLiquidityMedBnb: null }, { blockLiquidityMedBnb: '0.1' },
    { blockLiquidityMedBnb: NaN }, { blockLiquidityMedBnb: -Infinity }, { blockLiquidityMedBnb: Infinity }]) {
    assert.strictEqual(arm(tf).hit, false, JSON.stringify(tf));
  }
  assert.deepStrictEqual(arm({ blockLiquidityMedBnb: 0.1 }), { hit: true, blockLiquidityMedBnb: 0.1, buyCountRatioPct: null, bigBuyersCount: null, exempt: false, exemptBy: null });
  for (const tf of [
    { blockLiquidityMedBnb: 0.1, buyCountRatioPct: null, bigBuyersCount: 20 },
    { blockLiquidityMedBnb: 0.1, buyCountRatioPct: '80', bigBuyersCount: 20 },
    { blockLiquidityMedBnb: 0.1, buyCountRatioPct: NaN, bigBuyersCount: 20 },
    { blockLiquidityMedBnb: 0.1, buyCountRatioPct: 80, bigBuyersCount: null },
    { blockLiquidityMedBnb: 0.1, buyCountRatioPct: 80, bigBuyersCount: '9' },
    { blockLiquidityMedBnb: 0.1, buyCountRatioPct: 80, bigBuyersCount: Infinity },
  ]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, true, `豁免键脏/缺 → 豁免不成立照常拦：${JSON.stringify(tf)}`);
    assert.strictEqual(r.exempt, false);
  }
  assert.deepStrictEqual(arm({ blockLiquidityMedBnb: 0.1, buyCountRatioPct: 'x', bigBuyersCount: NaN }),
    { hit: true, blockLiquidityMedBnb: 0.1, buyCountRatioPct: null, bigBuyersCount: null, exempt: false, exemptBy: null });
});

console.log('B. 激活面 / 门层分派 / 链序');
check('B1 激活面：仅普通做市币（18 条末位本臂，倒数第二 mm_tail_quiet）；早买待确认 13 条不含本臂；其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [MM_ID]);
  assert.strictEqual(MM_POLICY().length, 26);
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 10], ARM);
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 9], 'mm_micro_bundle_streak');
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 8], 'mm_uniform_buy_amount');
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 11], 'mm_tail_quiet');
  assert.strictEqual(EARLY_POLICY().length, 31);
  assert.ok(!EARLY_POLICY().includes(ARM), '早买待确认不激活（同形状早买样本非负：med<=0.22 39 回合净 +0.869B）');
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 20], 'mm_thin_main_blocks');
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 19], 'mm_micro_bundle_streak');
  for (const t of PTR.POINT_TYPES) {
    if (t.id === MM_ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
  const rhythm = PTR.POINT_TYPES.find((t) => t.id === 'market_maker_rhythm_pit');
  assert.ok(!((rhythm.policy || {}).factorCheckArmActivate || []).includes(ARM), '强势做市币不激活');
  const late = PTR.POINT_TYPES.find((t) => t.id === 'market_maker_late_pit');
  assert.ok(!((late.policy || {}).factorCheckArmActivate || []).includes(ARM), '后段做市不激活');
});
check('B2 真门层分派（普通做市币）：案源 GOAT 形状 → 拒 factor_gate_mm_low_block_liquidity、门行三元组全真；豁免形状 / 键缺席 → 过且门行 [未命中, 激活, 不拦]', () => {
  const hit = viaReg(pol(MM_ID), { blockLiquidityMedBnb: 0.1989, buyCountRatioPct: 66.13, bigBuyersCount: 16 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [
    { blockLiquidityMedBnb: 0.1989, buyCountRatioPct: 73.91, bigBuyersCount: 13 }, // BINYA 豁免
    { blockLiquidityMedBnb: 0.2172, buyCountRatioPct: 75.36, bigBuyersCount: 20 }, // 羊眉吐气 豁免
    { blockLiquidityMedBnb: 0.3, buyCountRatioPct: 60, bigBuyersCount: 10 },        // 线上侧
    {},
  ]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B3 确认帧补门（早买确认）：本臂在早买 policy 中不激活、且被 stripConfirmGateSkipArms 剔除 → 早买确认帧不因低块额误拦', () => {
  const p = FP.stripConfirmGateSkipArms(pol(MM_ID));
  assert.ok(!p.factorCheckArmActivate.includes(ARM));
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: p.factorCheckArmActivate, armExempt: p.factorCheckArmExempt, trendFactors: { blockLiquidityMedBnb: 0.1, buyCountRatioPct: 50, bigBuyersCount: 2 } });
  assert.deepStrictEqual([r.pass, r.reason], [true, null]);
  assert.strictEqual(row(r).activated, false);
  assert.strictEqual(row(r).hit, true, '未激活仍展示命中');
  assert.strictEqual(row(r).blocked, false);
});
check('B4 链序：更前臂同命中时领拒因=更前臂（mm_heavy_sell_pressure 首位），本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
  const tf = { blockLiquidityMedBnb: 0.05, buyCountRatioPct: 50, bigBuyersCount: 2, blkNetBuyRatioPct: -20, currentVsLaunchPct: 135 };
  const both = viaReg(pol(MM_ID), tf);
  assert.strictEqual(both.reason, 'mm_heavy_sell_pressure');
  assert.ok(both.arms.includes(ARM));
  const only = viaReg(pol(MM_ID), { blockLiquidityMedBnb: 0.05, buyCountRatioPct: 50, bigBuyersCount: 2, blkNetBuyRatioPct: 60, currentVsLaunchPct: 135 });
  assert.strictEqual(only.reason, ARM);
  assert.deepStrictEqual(only.arms, [ARM]);
  // T432 reg_blk_net_buy_weak 在 both 帧（blkNetBuyRatioPct=-20）同样命中
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别 / 豁免留痕；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { blockLiquidityMedBnb: 0.1989, buyCountRatioPct: 66.13, bigBuyersCount: 16 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (51)], ARM);
  assert.strictEqual(ids[ids.length - (50)], 'mm_micro_bundle_streak');
  assert.strictEqual(ids[ids.length - (52)], 'mm_tail_quiet');
  const g = row(r);
  assert.strictEqual(g.label, '活跃度流动性·单块成交额过小弱庄');
  assert.ok(g.value.includes('0.1989B') && g.value.includes('66.13%') && g.value.includes('16'), g.value);
  assert.ok(g.line.includes('blockLiquidityMedBnb <= 0.22B') && g.line.includes('buyCountRatioPct>=73.9') && g.line.includes('bigBuyersCount>=8') && g.line.includes('普通做市币'), g.line);
  assert.strictEqual(g.category, 'liquidity');
  const ex = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { blockLiquidityMedBnb: 0.1989, buyCountRatioPct: 73.91, bigBuyersCount: 13 } });
  assert.ok(row(ex).value.includes('活跃买盘+大户在场豁免'), row(ex).value);
  assert.strictEqual(row(ex).hit, false);
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥479 + 触发层条件不含新键', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_low_block_liquidity:\s*'liquidity'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 479, `模板版本 ${v}`);
  for (const id of [MM_ID, EARLY_ID, 'market_maker_rhythm_pit', 'market_maker_late_pit']) {
    const mm = PTR.POINT_TYPES.find((t) => t.id === id);
    assert.ok(!mm.condition.includes('blockLiquidityMedBnb') && !mm.condition.includes('buyCountRatioPct') && !mm.condition.includes('bigBuyersCount'), `${id} 触发层条件不得新增键`);
  }
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy / 类别映射', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('T375 做市买点帧门·低单块成交额弱庄臂 mm_low_block_liquidity'));
  assert.ok(fp.includes('const MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB = 0.22;')
    && fp.includes('const MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BUY_COUNT_RATIO_PCT = 73.9;')
    && fp.includes('const MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS = 8;'));
  assert.ok(fp.includes('function armMmLowBlockLiquidity(tf)'));
  const armSrc = fp.slice(fp.indexOf('function armMmLowBlockLiquidity(tf)'), fp.indexOf('\n}', fp.indexOf('function armMmLowBlockLiquidity(tf)')) + 2);
  assert.ok(armSrc.includes('const med = f.blockLiquidityMedBnb;') && armSrc.includes('med <= MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB')
    && armSrc.includes('bcr >= MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BUY_COUNT_RATIO_PCT')
    && armSrc.includes('big >= MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS'));
  assert.ok(fp.includes("id: 'mm_low_block_liquidity', label: '活跃度流动性·单块成交额过小弱庄',"));
  assert.ok(fp.includes("mm_low_block_liquidity: 'liquidity'") && fp.includes("mm_low_block_liquidity: ['mm_low_block_liquidity']"));
  assert.ok(fp.includes('...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes('MM_LOW_BLOCK_LIQUIDITY_MAX_MED_BNB, MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BUY_COUNT_RATIO_PCT, MM_LOW_BLOCK_LIQUIDITY_EXEMPT_MIN_BIG_BUYERS, armMmLowBlockLiquidity,'));
  assert.ok(fp.includes("'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);"), '确认帧补门跳过集合含本臂');
  assert.ok(fp.includes("'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_recent_block_rise', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'mm_holder_recent4_weak', 'mm_top2_bundle_hold_low', 'mm_machine_net_buy_heavy', 'mm_early_real_holders_thin', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'high_hold_anchor_whale_buy', 'mm_late_weak_rebound_pit', 'high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin', 'mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip']);"), '显式激活臂集末位');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc) && /PT224=2026-12-18 T376/.test(rsrc));
  assert.strictEqual((rsrc.match(/'mm_low_block_liquidity'/g) || []).length, 1, '注册表带引号臂码恰 1 处（仅普通做市币清单）');
  assert.ok(rsrc.includes("'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"));
});

console.log('D. 真 FA 端到端（既有键 blockLiquidityMedBnb / buyCountRatioPct / bigBuyersCount 接线）');
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const T0 = 1700000000000;
function mkFA() { return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger); }
function tick(addr, { type = 'buy', blk, li = 1, ts, bnb = 0.1, w = '0xw1' } = {}) {
  return { token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8, block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme' };
}
function feed({ bigWallets }) {
  const fa = mkFA(); const addr = '0x' + 'ab'.repeat(20);
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'C', platform: 'fourmeme' });
  const rows = [];
  // 每块一个大户买 0.2B（块总额 0.2 / 单钱包 / 块内非多钱包捆绑 → mm_pure_pair_share 不命中）
  for (let i = 0; i < bigWallets; i++) rows.push(tick(addr, { blk: 100 + i, li: 1, ts: T0 + (i + 1) * 1000, bnb: 0.2, w: '0xbig' + i }));
  for (const r of rows) fa.processTick(r, { emitFactors: false });
  return fa.buildFactorMap(addr, T0 + 20000);
}
const ONLY = { factorCheckArmActivate: [ARM], factorCheckArmExempt: [] };
check('D1 真 FA：块成交额中位 ≤0.22 算出；8 个 0.19B 级大户在场 ∧ 买笔占比高 → 豁免放行；7 个大户 → 命中拦截', () => {
  const f8 = feed({ bigWallets: 8 });
  assert.strictEqual(f8.blockLiquidityMedBnb, 0.2, '8 个块各 0.2B → 中位 0.2');
  assert.strictEqual(f8.buyCountRatioPct, 100, '全买无卖');
  assert.strictEqual(f8.bigBuyersCount, 8, '8 个 0.2B 累计买家');
  const r8 = arm(f8);
  assert.deepStrictEqual([r8.hit, r8.exempt], [false, true]);
  const g8 = viaReg(ONLY, f8);
  assert.deepStrictEqual([g8.pass, g8.reason], [true, null]);
  assert.deepStrictEqual(triple(g8), [false, true, false]);
  const f7 = feed({ bigWallets: 7 });
  assert.strictEqual(f7.blockLiquidityMedBnb, 0.2);
  assert.strictEqual(f7.bigBuyersCount, 7);
  const r7 = arm(f7);
  assert.deepStrictEqual([r7.hit, r7.exempt], [true, false]);
  const g7 = viaReg(ONLY, f7);
  assert.deepStrictEqual([g7.pass, g7.reason, g7.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(g7), [true, true, true]);
});

console.log(`\n_test_mm_low_block_liquidity_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
