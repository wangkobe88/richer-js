#!/usr/bin/env node
'use strict';
// T357/T391：做市买点帧门·前期主买波次超小额多钱包捆绑臂 mm_thin_main_blocks（FP140 / PT280）零 DB 零网络单测
// 判据 = FA 三键合取（T391 改每钱包最大值口径）：
//   launchBuyBundleWaves >= 2（出生窗 ≥2 个「≥5 尘线钱包同块买入」的捆绑波次）
//   ∧ launchBundleWaveMinWallets >= 8（最早两个波次块中较小的尘线钱包数 ≥8 = 都是超多钱包捆绑）
//   ∧ launchBundleWaveMaxWalletBnb <= 0.17（最早两个波次块块内单钱包买入额最大值的较大者 ≤0.17 BNB = 每钱包超小额）
// 案源一（T357）：实盘 1d63ad47 回本猴 0xd3ef1879f2013c244e052bb96ae555a870fc7777，mm_early_confirm 早买 fire 帧
// （票龄 20.491s）：最前期两个捆绑波次块 139804562 / 139804573 各 10 钱包 0.7224 / 0.6386 BNB（每钱包最大 0.1269）；
// fire 帧 launchBuyBundleWaves=2 / launchBundleWaveMinWallets=10 / launchBundleWaveMaxWalletBnb=0.1269 → 命中；
// 后期 blk 582/583/584 有 0.31/0.37/0.20 单笔大额买入（钱包数仅 2 不成波次）→ 不用全史 maxBlockBuyBnb/top2BlockBuyBnb。
// fire 后 3.3s 同块 21 钱包砸 1.8813 BNB（block 139804593）→ −23.24%。
// 案源二（T391）：t384-w0 e10cc5f9 票 BUBBLECOIN 0x2b71615b48fed6038523a90f8fc90a49ea567777，mm_early_confirm 早买
// fire 帧（票龄 50.85s）：30s/40s/50s 三波捆绑买入（blk 212 14 户 0.9877B 最大 0.1171 / blk 235 8 户 0.4938B
// 最大 0.0915 / blk 257 8 户 0.7958B；邻块 213 单户 0.0503 不成波）；三波同出聚合路由 0x1de460，买后 58s/66s/70s
// 原批钱包同块集中全砸 −19.1%。旧第三腿 maxBnb<=0.79 被第一波块总额 0.9877 越过 → 改每钱包最大值 0.1171 <= 0.17 命中。
// 历史：FP105 初版 top2BlockBuyBnb<=1.51 四窗引擎 A/B 拦 94 票 Σ+3.03 B（净额 −3.0767 B）过宽；
// FP106 用全史 maxBlockBuyBnb 被用户澄清否定（后期大额买入污染全史）；FP107 改出生窗最早两波次键；FP140 改每钱包最大值口径。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator.js');

const ARM = 'mm_thin_main_blocks';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmThinMainBlocks;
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
check('A1 版本 FP140 / PT280；常量 2 / 8 / 0.17；注册：显式激活臂集、门码 [本臂]、类别=组织性', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_THIN_MAIN_BLOCKS_MIN_WAVES, 2);
  assert.strictEqual(FP.MM_THIN_MAIN_BLOCKS_MIN_WAVE_WALLETS, 8);
  assert.strictEqual(FP.MM_THIN_MAIN_BLOCKS_MAX_WAVE_WALLET_BNB, 0.17);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(53))[0], ARM, '显式激活臂集倒数第六（T372/T383/T382/T389 新臂）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(51))[0], 'mm_low_block_liquidity');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(54))[0], 'high_hold_holder_shrink');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(53))[0], ARM, '门码表倒数第六（T372/T383/T382/T389 新臂）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(51))[0], 'mm_low_block_liquidity');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(54))[0], 'high_hold_holder_shrink');
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'organized');
});
check('A2 恰线边界：2∧8∧0.17 → 命中；任一子条件不满足 → 不命中；回本猴 2∧10∧0.1269 → 命中；BUBBLECOIN 3∧8∧0.1171 → 命中；下一步档 0.2549 → 不命中', () => {
  assert.deepStrictEqual(arm({ launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 8, launchBundleWaveMaxWalletBnb: 0.17 }), { hit: true, waves: 2, waveMinWallets: 8, waveMaxWalletBnb: 0.17 });
  assert.strictEqual(arm({ launchBuyBundleWaves: 1, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.12 }).hit, false, '仅 1 个波次');
  assert.strictEqual(arm({ launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 7, launchBundleWaveMaxWalletBnb: 0.12 }).hit, false, '最小波次钱包 <8');
  assert.strictEqual(arm({ launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.1701 }).hit, false, '单钱包最大买入 >0.17');
  assert.strictEqual(arm({ launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.1269 }).hit, true, '案源一 回本猴（10/10 户、单钱包最大 0.1269）');
  assert.strictEqual(arm({ launchBuyBundleWaves: 3, launchBundleWaveMinWallets: 8, launchBundleWaveMaxWalletBnb: 0.1171, launchBundleWaveMaxBnb: 0.9877 }).hit, true, '案源二 BUBBLECOIN（三波 14/8/8 户、块总额 0.9877 越旧线但单钱包最大 0.1171）');
  assert.strictEqual(arm({ launchBuyBundleWaves: 3, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.1491, launchBundleWaveMaxBnb: 0.9894 }).hit, true, 'PORSCHE 同类（三波 10/10/7 户、单钱包最大 0.1491）');
  assert.strictEqual(arm({ launchBuyBundleWaves: 3, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.2549 }).hit, false, '下一步档 20（单钱包最大 0.2549）不得误伤');
  assert.strictEqual(arm({ launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 13, launchBundleWaveMaxWalletBnb: 0.4139 }).hit, false, 'who（单钱包最大 0.4139）不得误伤');
  assert.strictEqual(arm({ launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 4, launchBundleWaveMaxWalletBnb: 0.15 }).hit, false, 'FLAPPY 类少钱包 bundle 不得误伤');
});
check('A3 缺证据 fail-open：任一键 null / undefined / NaN / 字符串 / ±Infinity / 无键 → 不命中；有证据零值读数保留', () => {
  for (const tf of [null, undefined, {},
    { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 10 },
    { launchBuyBundleWaves: 2, launchBundleWaveMaxWalletBnb: 0.12 },
    { launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.12 },
    { launchBuyBundleWaves: null, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.12 },
    { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: null, launchBundleWaveMaxWalletBnb: 0.12 },
    { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: null },
    { launchBuyBundleWaves: '2', launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.12 },
    { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: NaN, launchBundleWaveMaxWalletBnb: 0.12 },
    { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: Infinity },
    { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: -Infinity, launchBundleWaveMaxWalletBnb: 0.12 }]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
  }
  assert.deepStrictEqual(arm({ launchBuyBundleWaves: 0, launchBundleWaveMinWallets: 0, launchBundleWaveMaxWalletBnb: 0 }), { hit: false, waves: 0, waveMinWallets: 0, waveMaxWalletBnb: 0 });
  // null vs 缺键读数均为 null
  assert.deepStrictEqual(arm({ launchBuyBundleWaves: 2, launchBundleWaveMinWallets: null, launchBundleWaveMaxWalletBnb: 0.12 }), { hit: false, waves: 2, waveMinWallets: null, waveMaxWalletBnb: 0.12 });
});

console.log('B. 激活面 / 门层分派 / 链序');
check('B1 激活面：强势做市币（T399）+ 低位做市币（T409）+ T429 新两类型 + 普通做市币 + 早买待确认共六类型；其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, ['market_maker_rhythm_pit', 'market_maker_low_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', MM_ID, EARLY_ID]);
  assert.deepStrictEqual(pol('market_maker_rhythm_pit').factorCheckArmActivate, ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', ARM]);
  assert.strictEqual(MM_POLICY().length, 26);
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 11], 'mm_tail_quiet');
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 12], ARM);
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 13], 'mm_first_block_pump_fade');
  assert.strictEqual(EARLY_POLICY().length, 31);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 20], ARM);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 21], 'mm_early_low_exact_sell');
  for (const t of PTR.POINT_TYPES) {
    if (t.id === 'market_maker_rhythm_pit' || t.id === 'market_maker_low_pit' || t.id === 'mm_early_organic_momentum' || t.id === 'high_momentum_cool_turnover' || t.id === MM_ID || t.id === EARLY_ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('B2 真门层分派（普通做市币）：案源波次形状 → 拒 factor_gate_mm_thin_main_blocks、门行三元组全真；非命中 / 键缺席 → 过且门行 [未命中, 激活, 不拦]', () => {
  const hit = viaReg(pol(MM_ID), { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.1269 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 9, launchBundleWaveMaxWalletBnb: 0.2549 }, {}]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B3 真门层分派（早买待确认）：案源一/案源二因子 → 拒本臂；下一步档形状（单钱包最大 0.2549）→ 过', () => {
  const caseTf = { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.1269, athVsFloorPct: 135.94, exactRoundTripSellSharePct: 100, famousBuySharePct: 0, bundle2WalletBnbSharePct: 84.37, bundle4WalletBuyerSharePct: 64.52, currentVsLaunchPct: 135.94, tradesNetBuyRatioLongWin: 95.21, blkNetBuyRatioPct: 10 };
  const hit = viaReg(pol(EARLY_ID), caseTf);
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM, 'mm_early_low_block_net_buy']]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  const t391Tf = { launchBuyBundleWaves: 3, launchBundleWaveMinWallets: 8, launchBundleWaveMaxWalletBnb: 0.1171, launchBundleWaveMaxBnb: 0.9877, athVsFloorPct: 89.54, exactRoundTripSellSharePct: 26.92, blkNetBuyRatioPct: 10, currentVsLaunchPct: 89.54, tradesNetBuyRatioLongWin: 48.91 };
  const hit391 = viaReg(pol(EARLY_ID), t391Tf);
  assert.ok(hit391.arms.includes(ARM), 'T391 BUBBLECOIN 案源帧命中本臂');
  assert.deepStrictEqual(triple(hit391), [true, true, true]);
  const isoPol = { ...pol(EARLY_ID), factorCheckArmActivate: pol(EARLY_ID).factorCheckArmActivate.filter((a) => !['mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high'].includes(a)) };
  const ok = viaReg(isoPol, { ...caseTf, launchBundleWaveMaxWalletBnb: 0.2549 });
  assert.deepStrictEqual([ok.pass, ok.reason], [true, null]);
  assert.deepStrictEqual(triple(ok), [false, true, false]);
});
check('B4 链序：更前臂同命中时领拒因=更前臂（mm_heavy_sell_pressure 在首位），本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
  const tf = { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.1269, blkNetBuyRatioPct: -20, currentVsLaunchPct: 135 };
  const both = viaReg(pol(MM_ID), tf);
  assert.strictEqual(both.reason, 'mm_heavy_sell_pressure');
  assert.ok(both.arms.includes(ARM));
  const bothEarly = viaReg(pol(EARLY_ID), tf);
  assert.strictEqual(bothEarly.reason, 'mm_heavy_sell_pressure');
  assert.ok(bothEarly.arms.includes(ARM));
  const only = viaReg(pol(MM_ID), { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.1269, blkNetBuyRatioPct: 20, currentVsLaunchPct: 135 });
  assert.strictEqual(only.reason, ARM);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { launchBuyBundleWaves: 2, launchBundleWaveMinWallets: 10, launchBundleWaveMaxWalletBnb: 0.1269 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (52)], 'mm_tail_quiet');
  assert.strictEqual(ids[ids.length - (53)], ARM);
  assert.strictEqual(ids[ids.length - (54)], 'high_hold_holder_shrink');
  assert.strictEqual(ids[ids.length - (66)], 'mm_big_block_buy');
  const g = row(r);
  assert.strictEqual(g.label, '组织性·前期主买波次超小额多钱包捆绑');
  assert.ok(g.value.includes('2 个') && g.value.includes('10 钱包') && g.value.includes('0.13B'), g.value);
  assert.ok(g.line.includes('launchBuyBundleWaves>=2') && g.line.includes('launchBundleWaveMinWallets>=8') && g.line.includes('launchBundleWaveMaxWalletBnb<=0.17B') && g.line.includes('穷庄'), g.line);
  assert.strictEqual(g.category, 'organized');
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥476 + 主包触发条件不含新键', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_thin_main_blocks:\s*'organized'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 476, `模板版本 ${v}`);
  for (const id of [MM_ID, EARLY_ID]) {
    const mm = PTR.POINT_TYPES.find((t) => t.id === id);
    assert.ok(!mm.condition.includes('launchBuyBundleWaves')
      && !mm.condition.includes('launchBundleWaveMinWallets')
      && !mm.condition.includes('launchBundleWaveMaxBnb')
      && !mm.condition.includes('launchBundleWaveMaxWalletBnb'), `${id} 触发层条件不得新增键`);
  }
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy / FA 新键接线', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';") && fp.includes('T357 做市买点帧门·前期两主买区块超小额超多钱包捆绑臂 mm_thin_main_blocks'));
  assert.ok(fp.includes('const MM_THIN_MAIN_BLOCKS_MIN_WAVES = 2;') && fp.includes('const MM_THIN_MAIN_BLOCKS_MIN_WAVE_WALLETS = 8;') && fp.includes('const MM_THIN_MAIN_BLOCKS_MAX_WAVE_WALLET_BNB = 0.17;'));  assert.ok(fp.includes('function armMmThinMainBlocks(tf)'));
  const armSrc = fp.slice(fp.indexOf('function armMmThinMainBlocks(tf)'), fp.indexOf('\n}', fp.indexOf('function armMmThinMainBlocks(tf)')) + 2);
  assert.ok(armSrc.includes('const wmw = f.launchBundleWaveMinWallets;') && armSrc.includes('const wmax = f.launchBundleWaveMaxWalletBnb;'));
  assert.ok(!armSrc.includes('launchBundleClusterSize') && !armSrc.includes('maxBlockBuyBnb'), '臂函数不得再读全史/首买簇键');
  assert.ok(!armSrc.includes('launchBundleWaveMaxBnb'), '臂函数不再读旧块总额键');
  assert.ok(fp.includes("id: 'mm_thin_main_blocks', label: '组织性·前期主买波次超小额多钱包捆绑',"));
  assert.ok(fp.includes("mm_thin_main_blocks: 'organized'") && fp.includes("mm_thin_main_blocks: ['mm_thin_main_blocks']"));
  assert.ok(fp.includes('...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes('MM_THIN_MAIN_BLOCKS_MIN_WAVES, MM_THIN_MAIN_BLOCKS_MIN_WAVE_WALLETS, MM_THIN_MAIN_BLOCKS_MAX_WAVE_WALLET_BNB, armMmThinMainBlocks,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc) && /PT235=2026-12-18 T387 修订/.test(rsrc));
  assert.strictEqual((rsrc.match(/'mm_thin_main_blocks'/g) || []).length, 6, '注册表带引号臂码恰 6 处（强势做市币 + 低位做市币 + T429 新两类型 + 普通做市币 + 早买待确认清单）');
  assert.ok(rsrc.includes("'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"));
  assert.ok(rsrc.includes("'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"));
  const fa = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes("'launchBundleWaveMinWallets', 'launchBundleWaveMaxBnb',") && fa.includes("'launchBundleWaveMaxWalletBnb',"));
  assert.ok(fa.includes('launchBundleWaveMinWallets: waveMinWallets,') && fa.includes('launchBundleWaveMaxBnb: waveMaxBnb,') && fa.includes('launchBundleWaveMaxWalletBnb: waveMaxWalletBnb,'));
  assert.ok(fa.includes('waveBlocks.sort((a, b) => a.blk - b.blk)') && fa.includes('const firstTwo = waveBlocks.slice(0, 2);'));
  const fb = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'), 'utf8');
  assert.ok(fb.includes('launchBundleWaveMinWallets: factorResults.launchBundleWaveMinWallets ?? null'));
  assert.ok(fb.includes('launchBundleWaveMaxBnb: factorResults.launchBundleWaveMaxBnb ?? null'));
  assert.ok(fb.includes('launchBundleWaveMaxWalletBnb: factorResults.launchBundleWaveMaxWalletBnb ?? null'));
});
check('C4 案源一（T357 回本猴）真实形状端到端：喂真 FA 最早两波次块（10 户 0.7224 / 10 户 0.6386 + 后期两户大额 0.3137/0.3682）→ fire 因子表新键命中本臂', () => {
  const T0 = 1790802000000;
  const ADDR = '0xcase357';
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'HBH', creatorAddress: null });
  const mk = (i, blk, w, amt) => ({ token_address: ADDR, trade_type: 'buy', trader_address: w, sender_address: w,
    price_bnb: 0.00001, price_usd: 5, bnb_amount: amt, token_amount: amt / 0.00001,
    block_number: blk, timestamp: T0 + 1000, tx_hash: '0xt' + i, log_index: i });
  const rows = [];
  let li = 0;
  rows.push(mk(li++, 541, 'dev', 0.1262));
  for (let i = 0; i < 10; i++) rows.push(mk(li++, 562, 'w562_' + i, 0.07224));
  for (let i = 0; i < 10; i++) rows.push(mk(li++, 573, 'w573_' + i, 0.06386));
  rows.push(mk(li++, 582, 'big1', 0.3137));
  rows.push(mk(li++, 582, 'big2', 0.3682));
  rows.push(mk(li++, 584, 'big3', 0.1501));
  for (const r of rows) fa.processTick(r, {});
  const tf = fa.buildFactorMap(ADDR, T0 + 5000);
  assert.strictEqual(tf.launchBuyBundleWaves, 2);
  assert.strictEqual(tf.launchBundleWaveMinWallets, 10);
  assert.strictEqual(tf.launchBundleWaveMaxBnb, 0.7224);
  assert.strictEqual(tf.launchBundleWaveMaxWalletBnb, 0.0722);
  assert.strictEqual(arm(tf).hit, true);
  // 全史最大块被后期大额单买拉高（如果还用全史 maxBlockBuyBnb 就会漏），新键不受影响
  assert.ok(tf.maxBlockBuyBnb >= 0.7224);
  const r = viaReg(pol(EARLY_ID), tf);
  assert.ok(r.arms.includes(ARM), '新键经真门层分派命中本臂');
  assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('C5 案源二（T391 BUBBLECOIN）真实形状端到端：三波 14/8/8 户（首块总额 0.9876 越旧 0.79 线、单钱包最大 0.1171）→ 新键命中本臂；旧块总额键不达标', () => {
  const T0 = 1791800000000;
  const ADDR = '0xcase391';
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'BBL', creatorAddress: null });
  const mk = (i, blk, w, amt, ts) => ({ token_address: ADDR, trade_type: 'buy', trader_address: w, sender_address: w,
    price_bnb: 0.00001, price_usd: 5, bnb_amount: amt, token_amount: amt / 0.00001,
    block_number: blk, timestamp: T0 + ts, tx_hash: '0xt' + i, log_index: i });
  const W1 = [0.1016, 0.1082, 0.0487, 0.0562, 0.1171, 0.0299, 0.0813, 0.0275, 0.1080, 0.0839, 0.0456, 0.0783, 0.0514, 0.0499];
  const W2 = [0.0763, 0.0697, 0.0370, 0.0375, 0.0480, 0.0915, 0.0718, 0.0620];
  const W3 = [0.1212, 0.0792, 0.1095, 0.1071, 0.0960, 0.1184, 0.0865, 0.0780];
  const rows = [];
  let li = 0;
  rows.push(mk(li++, 700, 'dev', 0.5, 1000));
  for (let i = 0; i < W1.length; i++) rows.push(mk(li++, 712, 'w1_' + i, W1[i], 31000));
  rows.push(mk(li++, 713, 'solo', 0.0503, 31000));
  for (let i = 0; i < W2.length; i++) rows.push(mk(li++, 735, 'w2_' + i, W2[i], 41000));
  for (let i = 0; i < W3.length; i++) rows.push(mk(li++, 757, 'w3_' + i, W3[i], 51000));
  for (const r of rows) fa.processTick(r, {});
  const tf = fa.buildFactorMap(ADDR, T0 + 52000);
  assert.strictEqual(tf.launchBuyBundleWaves, 3);
  assert.strictEqual(tf.launchBundleWaveMinWallets, 8);
  assert.ok(tf.launchBundleWaveMaxBnb > 0.79, `首块总额 ${tf.launchBundleWaveMaxBnb} 应越过旧 0.79 线`);
  assert.strictEqual(tf.launchBundleWaveMaxWalletBnb, 0.1171);
  assert.strictEqual(arm(tf).hit, true);
  const r = viaReg(pol(EARLY_ID), tf);
  assert.ok(r.arms.includes(ARM), '新键经真门层分派命中本臂');
  assert.deepStrictEqual(triple(r), [true, true, true]);
});

console.log(`\n_test_mm_thin_main_blocks_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
