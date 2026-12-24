#!/usr/bin/env node
'use strict';
// T383：做市买点帧门·连续小额多钱包捆绑块臂 mm_micro_bundle_streak（FP121 / PT231）零 DB 零网络单测
// 起因：用户看 t380 五窗 w0 票 能源币 `0xdbee62e433565fad831e106320ad430fdb287777` 信号页：「买入前形态
//   极差，属于超小额捆绑买入占比极高」→ 读 ticks（age 7.35s 买点前块 139661415/417/418/419/420 连续 5 块各
//   6/6/13/14/11 个不同钱包每钱包 0.04~0.06 BNB、走同一聚合路由 0x9689992f…、买入后同批钱包同块集体卖出）
//   → 用户「捆绑数量多/额度小到不正常…重新设计门」+「不要误伤…同一区块内买入钱包数 >= 4 跟当前形态还是
//   有点差异，我觉得把 4 改大一些」→ 阈值取 6。
// 判据 = FA 新键 microBundleBlockStreak >= 3：
//   「小额多钱包块」= 同块买入钱包数 >= 6 ∧ 该块每钱包买入额中位 <= 0.08 BNB（FA 常量 MICRO_BUNDLE_LINES）；
//   microBundleBlockStreak = 块号严格相邻（bn+1）的小额多钱包块最长连续数。
// 键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY），激活方=做市系四类型；确认帧补门跳过。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FA = require('../src/services/FourMemeFactorAggregator.js');

const ARM = 'mm_micro_bundle_streak';
const KEY = 'microBundleBlockStreak';
const CNT = 'microBundleBlockCount';
const MM_TYPES = ['market_maker_rhythm_pit', 'market_maker_low_pit', 'market_maker_regular_pit', 'mm_early_sellpoint_block', 'mm_early_confirm', 'late_pit_shakeout_reclaim', 'market_maker_late_pit'];
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmMicroBundleStreak;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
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
const viaPolicy = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), {
  armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf,
});

console.log('A. 判据真值表 + 常量 + 注册');
check('A1 版本 FP121 / PT231；常量 streak>=3 / K=6 / M=0.08；注册：显式激活臂集末位、门码表末位、类别=组织性协同、确认帧补门跳过', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP183');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_MICRO_BUNDLE_MIN_STREAK, 3);
  assert.deepStrictEqual(FA.MICRO_BUNDLE_LINES, { minWallets: 6, maxPerWalletMedianBnb: 0.08 });
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(55))[0], ARM, '显式激活臂集倒数第三（T382/T389 新臂）');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(55))[0], ARM, '门码表倒数第三（T382/T389 新臂）');
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'organized');
  assert.ok(FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '确认帧补门跳过');
  const stripped = FP.stripConfirmGateSkipArms(pol('market_maker_regular_pit'));
  assert.ok(!stripped.factorCheckArmActivate.includes(ARM), '确认帧补门剔除本臂');
  assert.ok(pol('market_maker_regular_pit').factorCheckArmActivate.includes(ARM), '普通买点帧 policy 原样保留');
});
check('A2 真值表：streak>=3 命中（恰线 3 命中、2 不命中）；能源币案源 streak=4 命中；0 不命中', () => {
  assert.deepStrictEqual(arm({ [KEY]: 3 }), { hit: true, streak: 3 });
  assert.deepStrictEqual(arm({ [KEY]: 2 }), { hit: false, streak: 2 });
  assert.deepStrictEqual(arm({ [KEY]: 4 }), { hit: true, streak: 4 });
  assert.deepStrictEqual(arm({ [KEY]: 0 }), { hit: false, streak: 0 });
});
check('A3 缺证据 fail-open：null / undefined / NaN / 字符串 / ±Infinity / 无键 → 不命中且 streak=null', () => {
  for (const tf of [null, undefined, {}, { [KEY]: null }, { [KEY]: '4' }, { [KEY]: NaN }, { [KEY]: Infinity }, { [KEY]: -Infinity }]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.streak, null, JSON.stringify(tf));
  }
});

console.log('B. 激活面 / 门层分派 / 链序');
check('B1 激活面=做市系四类型（rhythm / regular / early / late）；其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, MM_TYPES.filter((id) => id !== 'mm_early_sellpoint_block'), 'PT322：卖点早买空 FP 臂不激活本臂');
  assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, []);
  assert.deepStrictEqual(pol('market_maker_rhythm_pit').factorCheckArmActivate.slice(-7), [ARM, 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks', 'mm_small_bundle_share_high', 'mm_early_huge_block_buy']);
  assert.strictEqual(pol('market_maker_regular_pit').factorCheckArmActivate.length, 28);
  assert.strictEqual(pol('market_maker_regular_pit').factorCheckArmActivate.slice(-12)[0], ARM);
  assert.ok(pol('mm_early_confirm').factorCheckArmActivate.includes(ARM));
  assert.strictEqual(pol('mm_early_confirm').factorCheckArmActivate.slice(-23)[0], ARM);
  assert.deepStrictEqual(pol('market_maker_late_pit').factorCheckArmActivate, ['mm_late_no_pit_drop', 'mm_exact_roundtrip', ARM, 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_early_huge_block_buy']);
  for (const t of PTR.POINT_TYPES) {
    if (MM_TYPES.includes(t.id) && t.id !== 'mm_early_sellpoint_block') continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('B2 真门层分派（强势做市币 policy）：streak=4 拒 factor_gate_mm_micro_bundle_streak、三元组全真；streak=2 / 键缺席 → 过', () => {
  const rp = pol('market_maker_rhythm_pit');
  const hit = viaPolicy(rp, { [KEY]: 4 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ [KEY]: 2 }, {}]) {
    const ok = viaPolicy(rp, tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B3 链序：强势做市币 policy 内本臂在前（后接 mm_first_block_small_bundle）；两臂同命中时本臂领拒、本臂仍计入拦截集', () => {
  const rp = pol('market_maker_rhythm_pit');
  const both = viaPolicy(rp, { [KEY]: 4, launchFirstBlockWallets: 6, firstBlockBuyMaxWalletBnb: 0.1485, firstBlockBuyTotalBnb: 0.7132 });
  assert.strictEqual(both.reason, ARM);
  assert.ok(both.arms.includes(ARM));
  const only = viaPolicy(rp, { [KEY]: 1, launchFirstBlockWallets: 6, firstBlockBuyMaxWalletBnb: 0.1485, firstBlockBuyTotalBnb: 0.7132 });
  assert.strictEqual(only.reason, 'mm_first_block_small_bundle');
  assert.deepStrictEqual(only.arms, ['mm_first_block_small_bundle']);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别 / 命中；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: 4 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (55)], ARM);
  const g = row(r);
  assert.strictEqual(g.label, '组织性协同·连续小额多钱包捆绑块');
  assert.ok(g.value.includes('4 块'), g.value);
  assert.ok(g.line.includes('microBundleBlockStreak >= 3') && g.line.includes('≥6 个买入钱包') && g.line.includes('0.08 BNB') && g.line.includes('做市系四类型'), g.line);
  assert.strictEqual(g.category, 'organized');
  assert.strictEqual(g.hit, true);
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板版本 ≥480 + 触发层条件不含新键', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_micro_bundle_streak:\s*'organized'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 480, `模板版本 ${v}`);
  for (const id of MM_TYPES) {
    assert.ok(!PTR.POINT_TYPES.find((t) => t.id === id).condition.includes(KEY), `${id} 触发层条件不得新增键`);
  }
});
check('C3 接线源码锁：FA 常量/读点/键/导出；FP 臂函数/onlyHits/buildFactorGates/导出；注册表激活', () => {
  const fa = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes('const MICRO_BUNDLE_MIN_WALLETS = 6;') && fa.includes('const MICRO_BUNDLE_MAX_PER_WALLET_MEDIAN_BNB = 0.08;'));
  assert.ok(fa.includes('microBundleBlockStreak: _microBundleBlockStreak,') && fa.includes('microBundleBlockCount: _microBundleBlockCount,'));
  assert.ok(fa.includes('FourMemeFactorAggregator.MICRO_BUNDLE_LINES = Object.freeze({'));
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP183';") && fp.includes('function armMmMicroBundleStreak(tf)'));
  assert.ok(fp.includes("id: 'mm_micro_bundle_streak', label: '组织性协同·连续小额多钱包捆绑块',"));
  assert.ok(fp.includes("mm_micro_bundle_streak: 'organized'") && fp.includes("mm_micro_bundle_streak: ['mm_micro_bundle_streak']"));
  assert.ok(fp.includes('...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes('MM_MICRO_BUNDLE_MIN_STREAK, armMmMicroBundleStreak,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.strictEqual((rsrc.match(/'mm_micro_bundle_streak'/g) || []).length, 6, '注册表带引号臂码恰 6 处（T409 起做市系六类型；PT322 卖点早买空 FP 臂）');
});

console.log('D. 真 FA 端到端（块级钱包买额 → 连续小额多钱包块）');
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const T0 = 1700000000000;
function mkFA() { return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger); }
function tick(addr, { blk, li = 1, ts = T0 + 1000, bnb = 0.05, w = '0xw1' } = {}) {
  return {
    token_address: addr, trade_type: 'buy', trader_address: w, sender_address: w,
    price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
const WW = (n) => '0x' + String(n).padStart(40, '0');
function feedDirect(blocks) {
  const fa = mkFA(); const addr = '0x' + 'cd'.repeat(20);
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  for (const [blk, buys] of blocks) {
    let li = 0;
    for (const [w, bnb] of buys) fa.processTick(tick(addr, { blk, li: ++li, ts: T0 + 1000, bnb, w }), { emitFactors: false });
  }
  return fa.buildFactorMap(addr, T0 + 1000);
}
function feedDefer(blocks, order) {
  const fa = mkFA(); const addr = '0x' + 'cd'.repeat(20);
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  const rows = [];
  for (const [blk, buys] of blocks) {
    let li = 0;
    for (const [w, bnb] of buys) rows.push(tick(addr, { blk, li: ++li, ts: T0 + 1000, bnb, w }));
  }
  for (const r of rows) fa.processTick(r, { emitFactors: false, deferWallet: true });
  const ord = order || rows.map((_, i) => i);
  for (const i of ord) fa.applyWalletTick(rows[i]);
  return fa.buildFactorMap(addr, T0 + 1000);
}
const microBlock = (blk, n = 6, bnb = 0.05) => [blk, Array.from({ length: n }, (_, i) => [WW(blk * 100 + i), bnb])];
check('D1 真 FA：连续 3 块各 6 钱包 ×0.05 → streak=3 命中；夹一块非小块/不足 6 钱包/中位 >0.08 → 断开不命中', () => {
  const f3 = feedDirect([microBlock(100), microBlock(101), microBlock(102)]);
  assert.strictEqual(f3[KEY], 3);
  assert.strictEqual(f3[CNT], 3);
  assert.strictEqual(arm(f3).hit, true);
  const g = viaPolicy(pol('market_maker_rhythm_pit'), f3);
  assert.deepStrictEqual([g.pass, g.reason], [false, ARM]);
  assert.ok(g.arms.includes(ARM));
  // 2 块连续（不足 3）→ 不命中
  const f2 = feedDirect([microBlock(100), microBlock(101)]);
  assert.strictEqual(f2[KEY], 2);
  assert.strictEqual(arm(f2).hit, false);
  // 5 钱包不足 K=6 → 不算小块
  const f5 = feedDirect([microBlock(100, 5), microBlock(101, 5), microBlock(102, 5)]);
  assert.strictEqual(f5[KEY], 0);
  // 中位 0.09 > 0.08 → 不算小块
  const f9 = feedDirect([microBlock(100, 6, 0.09), microBlock(101, 6, 0.09), microBlock(102, 6, 0.09)]);
  assert.strictEqual(f9[KEY], 0);
  // 块号不连续（100,101,103）→ max run 2
  const fgap = feedDirect([microBlock(100), microBlock(101), microBlock(103)]);
  assert.strictEqual(fgap[KEY], 2);
  assert.strictEqual(fgap[CNT], 3);
});
check('D2 两阶段 defer 乱序回推与直推逐位一致（streak / count 收敛）', () => {
  const blocks = [microBlock(100), microBlock(101), microBlock(102), microBlock(103)];
  const d = feedDirect(blocks);
  const rev = feedDefer(blocks, blocks.flatMap((b) => b[1].map((_, i) => i)).reverse().map((_, i, arr) => arr.length - 1 - i));
  assert.strictEqual(d[KEY], 4);
  assert.strictEqual(rev[KEY], d[KEY]);
  assert.strictEqual(rev[CNT], d[CNT]);
});

console.log(`\n_test_mm_micro_bundle_streak: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
