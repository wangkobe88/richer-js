#!/usr/bin/env node
'use strict';
// T389：做市买点帧门·买单额度同区间（单庄分仓）臂 mm_uniform_buy_amount（FP122 / PT235）零 DB 零网络单测
// 起因：用户看 t384-w0 票 666 `0x8e4862f8b3659c47d323d4690426c55be5957777` 信号页：「所有的买入额度，基本上
//   都在一个区间，这种单庄币的味道非常浓」→ 读 ticks 核实：全生命周期 50 笔买额 5.10B 中 0.0988×6 /
//   0.1317×3 等额分仓、同 router 买入 65%、39/49 钱包跨块复现、27 钱包原数往返；买点帧（age 3.7s，14 笔买
//   0 卖）去尘 ≥0.01 的 13 笔中位 0.1632，核心带（金额 ≥ 中位买额 × 0.5）10 笔落在 0.1248~0.219 = max/min 1.755。
// 判据 = FA 新键两键合取：
//   buyAmountCoreRatio <= 2.2（核心带最大买额 ÷ 最小买额）∧ buyAmountCoreCount >= 10（核心带买单笔数）。
// 键缺席 / 非有限数 → fail-open 不命中；显式激活臂（ACTIVATION_ONLY），激活方=做市系四类型；确认帧补门跳过。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FA = require('../src/services/FourMemeFactorAggregator.js');

const ARM = 'mm_uniform_buy_amount';
const KEY_R = 'buyAmountCoreRatio';
const KEY_C = 'buyAmountCoreCount';
const MM_TYPES = ['market_maker_rhythm_pit', 'market_maker_low_pit', 'market_maker_regular_pit', 'mm_early_sellpoint_block', 'mm_early_confirm', 'late_pit_shakeout_reclaim', 'market_maker_late_pit'];
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmUniformBuyAmount;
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
check('A1 版本 FP122 / PT235；常量 2.2 / 10；注册：显式激活臂集末位、门码表末位、类别=组织性协同、确认帧补门跳过', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP183');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_UNIFORM_BUY_AMOUNT_MAX_CORE_RATIO, 2.2);
  assert.strictEqual(FP.MM_UNIFORM_BUY_AMOUNT_MIN_CORE_COUNT, 10);
  assert.deepStrictEqual(FA.BUY_AMOUNT_CORE_LINES, { dustBnb: 0.01, halfMedianFactor: 0.5 });
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(53))[0], ARM, '显式激活臂集倒数第四');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(53))[0], ARM, '门码表倒数第四');
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'organized');
  assert.ok(FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '确认帧补门跳过');
  const stripped = FP.stripConfirmGateSkipArms(pol('market_maker_regular_pit'));
  assert.ok(!stripped.factorCheckArmActivate.includes(ARM), '确认帧补门剔除本臂');
  assert.ok(pol('market_maker_regular_pit').factorCheckArmActivate.includes(ARM), '普通买点帧 policy 原样保留');
});
check('A2 真值表：ratio<=2.2 ∧ count>=10 命中；恰线/案源值命中、越线不命中', () => {
  assert.deepStrictEqual(arm({ [KEY_R]: 1.76, [KEY_C]: 10 }), { hit: true, coreRatio: 1.76, coreCount: 10 });
  assert.deepStrictEqual(arm({ [KEY_R]: 2.2, [KEY_C]: 10 }), { hit: true, coreRatio: 2.2, coreCount: 10 });
  assert.strictEqual(arm({ [KEY_R]: 2.21, [KEY_C]: 10 }).hit, false);
  assert.strictEqual(arm({ [KEY_R]: 1.5, [KEY_C]: 9 }).hit, false);
  assert.strictEqual(arm({ [KEY_R]: 1.0, [KEY_C]: 20 }).hit, true);
  assert.strictEqual(arm({ [KEY_R]: 2.5, [KEY_C]: 20 }).hit, false);
});
check('A3 缺证据 fail-open：null / undefined / 缺键 / 非有限数 / 字符串 → 不命中', () => {
  for (const tf of [
    null, undefined, {},
    { [KEY_R]: null, [KEY_C]: 10 }, { [KEY_R]: 1.7, [KEY_C]: null },
    { [KEY_R]: 1.7, [KEY_C]: 10 },
    { [KEY_R]: NaN, [KEY_C]: 10 }, { [KEY_R]: 1.7, [KEY_C]: NaN },
    { [KEY_R]: '1.7', [KEY_C]: 10 }, { [KEY_R]: 1.7, [KEY_C]: '10' },
    { [KEY_R]: Infinity, [KEY_C]: 10 },
  ]) {
    if (tf && Object.prototype.hasOwnProperty.call(tf, KEY_R) && Object.prototype.hasOwnProperty.call(tf, KEY_C)
      && tf[KEY_R] === 1.7 && tf[KEY_C] === 10) continue; // 完整有效形状单独在 A2 断言
    const r = arm(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
  }
  assert.strictEqual(arm({ [KEY_R]: 1.7, [KEY_C]: 10 }).hit, true);
  assert.strictEqual(arm({ [KEY_R]: null, [KEY_C]: 10 }).coreRatio, null);
  assert.strictEqual(arm({ [KEY_R]: 1.7 }).coreCount, null);
});

console.log('B. 激活面 / 门层分派 / 链序');
check('B1 激活面=做市系四类型（rhythm / regular / early / late）；其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, MM_TYPES.filter((id) => id !== 'mm_early_sellpoint_block'), 'PT322：卖点早买空 FP 臂不激活本臂');
  assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, []);
  for (const id of MM_TYPES) {
    if (id === 'mm_early_sellpoint_block') continue;
    if (id === 'market_maker_low_pit') {
      assert.strictEqual(pol(id).factorCheckArmActivate.slice(-4)[0], ARM, `${id} 清单倒数第三（已移除 post_peak；非目标不动）`);
    } else if (id === 'market_maker_rhythm_pit') {
      assert.strictEqual(pol(id).factorCheckArmActivate.slice(-5)[0], ARM, `${id} 清单倒数第四（PT334 末位追加巨块臂）`);
    } else if (id === 'market_maker_regular_pit') {
      assert.strictEqual(pol(id).factorCheckArmActivate.slice(-11)[0], ARM, `${id} 清单倒数第九`);
    } else if (id === 'mm_early_confirm') {
      assert.strictEqual(pol(id).factorCheckArmActivate.slice(-22)[0], ARM, `${id} 清单倒数第十七`);
    } else if (id === 'late_pit_shakeout_reclaim') {
      assert.strictEqual(pol(id).factorCheckArmActivate.slice(-4)[0], ARM, `${id} 清单倒数第四`);
    } else if (id === 'market_maker_late_pit') {
      assert.strictEqual(pol(id).factorCheckArmActivate.slice(-8)[0], ARM, `${id} 清单倒数第七（PT334 末位追加巨块臂）`);
    } else {
      assert.strictEqual(pol(id).factorCheckArmActivate.slice(-5)[0], ARM, `${id} 清单倒数第四`);
    }
  }
  assert.strictEqual(pol('market_maker_regular_pit').factorCheckArmActivate.length, 28);
  assert.strictEqual(pol('mm_early_confirm').factorCheckArmActivate.length, 35);
  assert.deepStrictEqual(pol('market_maker_late_pit').factorCheckArmActivate, ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', ARM, 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_early_huge_block_buy']);
  assert.deepStrictEqual(pol('market_maker_rhythm_pit').factorCheckArmActivate, ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', ARM, 'mm_dev_partial_sell', 'mm_thin_main_blocks', 'mm_small_bundle_share_high', 'mm_early_huge_block_buy']);
  for (const t of PTR.POINT_TYPES) {
    if (MM_TYPES.includes(t.id)) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('B2 真门层分派（普通做市币 policy）：ratio=1.76 count=10 拒 mm_uniform_buy_amount、三元组全真；count=9 / 键缺席 → 过', () => {
  const rp = pol('market_maker_regular_pit');
  const hit = viaPolicy(rp, { [KEY_R]: 1.76, [KEY_C]: 10 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ [KEY_R]: 1.76, [KEY_C]: 9 }, { [KEY_R]: 2.5, [KEY_C]: 12 }, {}]) {
    const ok = viaPolicy(rp, tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B3 链序：末位追加——前臂（mm_micro_bundle_streak）同命中时前臂领拒、本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
  const rp = pol('market_maker_regular_pit');
  const both = viaPolicy(rp, { microBundleBlockStreak: 4, [KEY_R]: 1.76, [KEY_C]: 10 });
  assert.strictEqual(both.reason, 'mm_micro_bundle_streak');
  assert.ok(both.arms.includes(ARM) && both.arms.includes('mm_micro_bundle_streak'));
  const only = viaPolicy(rp, { microBundleBlockStreak: 0, [KEY_R]: 1.76, [KEY_C]: 10 });
  assert.strictEqual(only.reason, ARM);
  assert.deepStrictEqual(only.arms, [ARM]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别 / 命中；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY_R]: 1.76, [KEY_C]: 10 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (53)], ARM);
  const g = row(r);
  assert.strictEqual(g.label, '组织性协同·买单额度同区间（单庄分仓）');
  assert.ok(g.value.includes('1.76×') && g.value.includes(' 10'), g.value);
  assert.ok(g.line.includes('buyAmountCoreRatio <= 2.2') && g.line.includes('buyAmountCoreCount >= 10') && g.line.includes('做市系四类型'), g.line);
  assert.strictEqual(g.category, 'organized');
  assert.strictEqual(g.hit, true);
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板版本 ≥483 + 触发层条件不含新键', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_uniform_buy_amount:\s*'organized'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 483, `模板版本 ${v}`);
  for (const id of MM_TYPES) {
    const cond = PTR.POINT_TYPES.find((t) => t.id === id).condition;
    assert.ok(!cond.includes(KEY_R) && !cond.includes(KEY_C), `${id} 触发层条件不得新增键`);
  }
});
check('C3 接线源码锁：FA 常量/读点/键/导出；FP 臂函数/onlyHits/buildFactorGates/导出；注册表激活', () => {
  const fa = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes('const BUY_AMOUNT_CORE_DUST_BNB = 0.01;') && fa.includes('const BUY_AMOUNT_CORE_HALF_MEDIAN_FACTOR = 0.5;'));
  assert.ok(fa.includes('_buyAmountsAll: []'));
  assert.ok(fa.includes('state._buyAmountsAll.push(bnbAmount)'));
  assert.ok(fa.includes('buyAmountCoreCount: _buyAmountCoreCount,') && fa.includes('buyAmountCoreRatio: _buyAmountCoreRatio,'));
  assert.ok(fa.includes('FourMemeFactorAggregator.BUY_AMOUNT_CORE_LINES = Object.freeze({'));
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP183';") && fp.includes('function armMmUniformBuyAmount(tf)'));
  assert.ok(fp.includes("id: 'mm_uniform_buy_amount', label: '组织性协同·买单额度同区间（单庄分仓）',"));
  assert.ok(fp.includes("mm_uniform_buy_amount: 'organized'") && fp.includes("mm_uniform_buy_amount: ['mm_uniform_buy_amount']"));
  assert.ok(fp.includes('...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes('MM_UNIFORM_BUY_AMOUNT_MAX_CORE_RATIO, MM_UNIFORM_BUY_AMOUNT_MIN_CORE_COUNT, armMmUniformBuyAmount,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.strictEqual((rsrc.match(/'mm_uniform_buy_amount'/g) || []).length, 6, '注册表带引号臂码恰 6 处（T409 起做市系六类型；PT322 卖点早买空 FP 臂）');
});

console.log('D. 真 FA 端到端（全史买单金额 → 核心带笔数/比例）');
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
const T0 = 1700000000000;
function mkFA() { return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger); }
const WW = (n) => '0x' + String(n).padStart(40, '0');
function tick(addr, { blk, li = 1, ts = T0 + 1000, bnb = 0.05, w = '0xw1', type = 'buy' } = {}) {
  return {
    token_address: addr, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
const CASE_AMOUNTS = [0.1998, 0.1383, 0.168, 0.1248, 0.0297, 0.1496, 0.1632, 0.1887, 0.1692, 0.1998, 0.219, 0.0497, 0.0495];
function feedDirect(amounts, extraDust = []) {
  const fa = mkFA(); const addr = '0x' + 'ab'.repeat(20);
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  const all = amounts.concat(extraDust);
  all.forEach((bnb, i) => {
    fa.processTick(tick(addr, { blk: 100 + Math.floor(i / 3), li: (i % 3) + 1, bnb, w: WW(i + 1) }), { emitFactors: false });
  });
  return fa.buildFactorMap(addr, T0 + 1000);
}
function feedDefer(amounts, order) {
  const fa = mkFA(); const addr = '0x' + 'ab'.repeat(20);
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  const rows = amounts.map((bnb, i) => tick(addr, { blk: 100 + Math.floor(i / 3), li: (i % 3) + 1, bnb, w: WW(i + 1) }));
  for (const r of rows) fa.processTick(r, { emitFactors: false, deferWallet: true });
  const ord = order || rows.map((_, i) => i);
  for (const i of ord) fa.applyWalletTick(rows[i]);
  return fa.buildFactorMap(addr, T0 + 1000);
}
check('D1 真 FA：案源票 13 笔去尘买额 → coreCount=10、coreRatio=1.75、臂命中；门层拒', () => {
  const f = feedDirect(CASE_AMOUNTS);
  assert.strictEqual(f[KEY_C], 10);
  assert.ok(Math.abs(f[KEY_R] - 1.75) < 0.01, String(f[KEY_R]));
  assert.strictEqual(arm(f).hit, true);
  const g = viaPolicy(pol('mm_early_confirm'), f);
  assert.deepStrictEqual([g.pass, g.reason], [false, ARM]);
});
check('D2 尘单（<0.01）不进核心/中位统计：加 0.005/0.001 两笔尘买，两键逐位不变', () => {
  const a = feedDirect(CASE_AMOUNTS);
  const b = feedDirect(CASE_AMOUNTS, [0.005, 0.001, 0.009]);
  assert.strictEqual(b[KEY_C], a[KEY_C]);
  assert.strictEqual(b[KEY_R], a[KEY_R]);
  assert.strictEqual(b[KEY_C], 10);
});
check('D3 边界：仅 9 笔核心带 → count=9 不命中；核心带跨度 2.5 倍 → ratio=2.5 不命中', () => {
  // 8 笔 0.10 + 1 笔 0.11 全部 ≥0.5×中位 → 9 笔核心带（外加 1 笔 <0.5 中位不影响核心带）→ count 9 不命中
  const nine = feedDirect([0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.11, 0.02]);
  assert.strictEqual(nine[KEY_C], 9);
  assert.strictEqual(arm(nine).hit, false);
  // 12 笔 0.10~0.25（核心带 max/min=2.5）→ ratio=2.5 不命中
  const wide = feedDirect([0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.25, 0.25, 0.25, 0.25, 0.25, 0.25]);
  assert.strictEqual(wide[KEY_C], 12);
  assert.ok(Math.abs(wide[KEY_R] - 2.5) < 0.01, String(wide[KEY_R]));
  assert.strictEqual(arm(wide).hit, false);
  // 核心带恰 2.2 倍（11 笔 0.10 + 1 笔 0.22）→ 命中
  const edge = feedDirect([0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.22]);
  assert.strictEqual(edge[KEY_C], 12);
  assert.ok(Math.abs(edge[KEY_R] - 2.2) < 0.01, String(edge[KEY_R]));
  assert.strictEqual(arm(edge).hit, true);
});
check('D4 两阶段 defer 乱序回推与直推逐位一致（每买 tick 恰计一次，不双计）', () => {
  const d = feedDirect(CASE_AMOUNTS);
  const n = CASE_AMOUNTS.length;
  const rev = feedDefer(CASE_AMOUNTS, Array.from({ length: n }, (_, i) => n - 1 - i));
  assert.strictEqual(rev[KEY_C], d[KEY_C]);
  assert.strictEqual(rev[KEY_R], d[KEY_R]);
  assert.strictEqual(rev[KEY_C], 10);
});
check('D5 空/无买单：coreCount=0、coreRatio=null（缺证据 fail-open 不命中）', () => {
  const fa = mkFA(); const addr = '0x' + 'ef'.repeat(20);
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  fa.processTick(tick(addr, { blk: 100, li: 1, bnb: 0.05, w: WW(1), type: 'sell' }), { emitFactors: false });
  const f = fa.buildFactorMap(addr, T0 + 1000);
  assert.strictEqual(f[KEY_C], 0);
  assert.strictEqual(f[KEY_R], null);
  assert.strictEqual(arm(f).hit, false);
});

console.log(`\n_test_mm_uniform_buy_amount: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
