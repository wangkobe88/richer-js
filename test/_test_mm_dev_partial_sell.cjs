#!/usr/bin/env node
'use strict';
// T394：做市买点帧门·dev 自买仓已部分减持臂 mm_dev_partial_sell（FP140 / PT280）零 DB 零网络单测
// 起因：用户看 t384-w0 e10cc5f9 票 窃听风云 0x55589154564381863e60e775f5618343fe367777 信号页：
//   「直观上看，无钱弱庄币」→ 读 ticks：dev 创建交易自买 0.7B＝11.23% 总供应，t+8s / t+10s 已连卖 2 笔 0.42B
//   （自买 token 的 46%），买点（t+11.35s）留存 6.06%＝54%；买后 16s −15.1% 全清。
// 判据 = FA 既有两键（T304 dev 筹码两键，零新因子键）三条件合取：
//   devSelfBuySupplyPct >= 7.5 ∧ devHoldSupplyPct > devSelfBuySupplyPct×50% ∧ devHoldSupplyPct <= devSelfBuySupplyPct×75%+ε
//   缺证据 fail-open；显式激活臂，激活方=做市系四类型；确认帧补门跳过。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');

const ARM = 'mm_dev_partial_sell';
const K_SELF = 'devSelfBuySupplyPct';
const K_HOLD = 'devHoldSupplyPct';
const MM_TYPES = ['market_maker_rhythm_pit', 'market_maker_low_pit', 'market_maker_regular_pit', 'mm_early_sellpoint_block', 'mm_early_confirm', 'late_pit_shakeout_reclaim', 'market_maker_late_pit'];
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmDevPartialSell;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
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
const viaPolicy = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), {
  armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf,
});

console.log('A. 判据真值表 + 常量 + 注册');
check('A1 版本 FP140 / PT280；常量 7.5 / 50 / 75；注册：显式激活臂集含本臂、门码 [本臂]、类别=参与结构、确认帧补门跳过', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP183');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_DEV_PARTIAL_SELL_MIN_SELFBUY_PCT, 7.5);
  assert.strictEqual(FP.MM_DEV_PARTIAL_SELL_MIN_HOLD_PCT, 6);
  assert.strictEqual(FP.MM_DEV_PARTIAL_SELL_MIN_RETAIN_PCT, 50);
  assert.strictEqual(FP.MM_DEV_PARTIAL_SELL_MAX_RETAIN_PCT, 75);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(52))[0], ARM, '显式激活臂集倒数第二（T393 新臂后）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(51))[0], 'mm_no_buyer_after_first_wave', '显式激活臂集末位（T393）');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(52))[0], ARM, '门码表倒数第二（T393 新臂后）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(51))[0], 'mm_no_buyer_after_first_wave', '门码表末位（T393）');
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
  assert.ok(FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '确认帧补门跳过');
  const stripped = FP.stripConfirmGateSkipArms(pol('market_maker_regular_pit'));
  assert.ok(!stripped.factorCheckArmActivate.includes(ARM), '确认帧补门剔除本臂');
  assert.ok(pol('market_maker_regular_pit').factorCheckArmActivate.includes(ARM), '普通买点帧 policy 原样保留');
});
check('A2 真值表：案源值 11.23→6.06 命中；持仓 ≥6% 下界；留存比 (50%,75%] 恰线；ε 容差；越线不命中', () => {
  const t = arm({ [K_SELF]: 11.227520402985512, [K_HOLD]: 6.062861017612177 });
  assert.strictEqual(t.hit, true);
  assert.strictEqual(t.retainPct, 54);
  assert.deepStrictEqual(arm({ [K_SELF]: 10, [K_HOLD]: 7.5 }), { hit: true, selfBuyPct: 10, holdPct: 7.5, retainPct: 75 });
  assert.strictEqual(arm({ [K_SELF]: 10, [K_HOLD]: 6 }).hit, true, '持仓恰 6% 命中');
  assert.strictEqual(arm({ [K_SELF]: 10, [K_HOLD]: 5.9999 }).hit, false, '持仓不足 6% 不命中（防误伤）');
  assert.strictEqual(arm({ [K_SELF]: 12, [K_HOLD]: 6.0001 }).hit, true, '自买 12% 留存恰 >50% 且持仓 ≥6 命中');
  assert.strictEqual(arm({ [K_SELF]: 10, [K_HOLD]: 5.0001 }).hit, false, '留存 50.001% 但持仓 <6 → 不命中');
  assert.strictEqual(arm({ [K_SELF]: 10, [K_HOLD]: 5 }).hit, false, '留存恰 50%（未卖 ≥25%）不命中');
  assert.strictEqual(arm({ [K_SELF]: 10, [K_HOLD]: 7.5000005 }).hit, true, '0.750000 浮点边界 ε 容差内命中');
  assert.strictEqual(arm({ [K_SELF]: 10, [K_HOLD]: 7.51 }).hit, false, '留存 75.1% 不命中');
  assert.strictEqual(arm({ [K_SELF]: 8.0, [K_HOLD]: 6.0 }).hit, true, 'self 8 / hold 6 / ratio 0.75 → 命中');
  assert.strictEqual(arm({ [K_SELF]: 7.49, [K_HOLD]: 6.0 }).hit, false, 'self 不足 7.5 不命中');
  assert.strictEqual(arm({ [K_SELF]: 10, [K_HOLD]: 10 }).hit, false, '没卖不命中');
  assert.strictEqual(arm({ [K_SELF]: 10, [K_HOLD]: 3 }).hit, false, '卖超一半不命中');
});
check('A3 缺证据 fail-open：null / undefined / 缺键 / 非有限数 / 字符串 → 不命中', () => {
  for (const tf of [
    null, undefined, {},
    { [K_SELF]: null, [K_HOLD]: 6 }, { [K_SELF]: 10, [K_HOLD]: null },
    { [K_SELF]: NaN, [K_HOLD]: 6 }, { [K_SELF]: 10, [K_HOLD]: NaN },
    { [K_SELF]: '10', [K_HOLD]: 6 }, { [K_SELF]: 10, [K_HOLD]: '6' },
    { [K_SELF]: Infinity, [K_HOLD]: 6 },
  ]) {
    assert.strictEqual(arm(tf).hit, false, JSON.stringify(tf));
  }
  assert.strictEqual(arm({ [K_SELF]: null, [K_HOLD]: 6 }).selfBuyPct, null);
  assert.strictEqual(arm({ [K_SELF]: 10, [K_HOLD]: null }).holdPct, null);
});

console.log('B. 激活面 / 门层分派 / 链序');
check('B1 激活面=做市系六类型 + T429 新两类型（rhythm / low / 新 A / 新 B / regular / early / late / shakeout）；其余类型一律不激活', () => {
  const T429_ON = ['mm_early_organic_momentum', 'high_momentum_cool_turnover'];
  const ON = ['market_maker_rhythm_pit', 'market_maker_low_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'mm_early_organic_absorption', 'market_maker_regular_pit', 'mm_early_confirm', 'late_pit_shakeout_reclaim', 'market_maker_late_pit'];
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, ON);
  for (const id of MM_TYPES) {
    if (id === 'mm_early_sellpoint_block') {
      assert.deepStrictEqual(pol(id).factorCheckArmActivate, [], `${id} Round0b 空 FP 臂（PT322）不激活任何显式臂`);
    } else if (id === 'mm_early_confirm') {
      assert.deepStrictEqual(pol(id).factorCheckArmActivate.slice(-21), [ARM, 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'], `${id} 清单倒数两次 + 续三/续四门`);
    } else if (id === 'late_pit_shakeout_reclaim') {
      assert.deepStrictEqual(pol(id).factorCheckArmActivate.slice(-3), [ARM, 'mm_recent_block_rise', 'mm_top2_bundle_hold_low'], `${id} 清单倒数第三`);
    } else if (id === 'market_maker_late_pit') {
      // PT334：末位追加 mm_early_huge_block_buy（本臂退居倒数第五）
      assert.deepStrictEqual(pol(id).factorCheckArmActivate.slice(-7), [ARM, 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_early_huge_block_buy'], `${id} 清单倒数第五`);
    } else if (id === 'market_maker_low_pit' || id === 'market_maker_rhythm_pit') {
      // T446 起强势做市币末位追加 mm_small_bundle_share_high；PT334 rhythm 末位再追加 mm_early_huge_block_buy（low_pit 非目标不动）
      if (id === 'market_maker_low_pit') assert.deepStrictEqual(pol(id).factorCheckArmActivate.slice(-3), [ARM, 'mm_thin_main_blocks', 'mm_small_bundle_share_high'], `${id} 清单倒数第三（已移除 post_peak；非目标不自追加）`); else assert.deepStrictEqual(pol(id).factorCheckArmActivate.slice(-4), [ARM, 'mm_thin_main_blocks', 'mm_small_bundle_share_high', 'mm_early_huge_block_buy'], `${id} 清单倒数第三（PT334 追加巨块臂）`);
    } else if (id === 'market_maker_regular_pit') {
      assert.strictEqual(pol(id).factorCheckArmActivate.slice(-10)[0], ARM, `${id} 清单倒数第八（P-20261222-0400 末位追加新臂）`);
    } else {
      assert.strictEqual(pol(id).factorCheckArmActivate.slice(-2)[0], ARM, `${id} 清单末位`);
    }
  }
  for (const id of T429_ON) assert.ok(pol(id).factorCheckArmActivate.includes(ARM), `${id} 共用九条保护臂含本臂`);
  assert.strictEqual(pol('market_maker_regular_pit').factorCheckArmActivate.length, 28);
  assert.strictEqual(pol('mm_early_confirm').factorCheckArmActivate.length, 35);
  assert.deepStrictEqual(pol('market_maker_late_pit').factorCheckArmActivate, ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', ARM, 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_early_huge_block_buy']);
  assert.deepStrictEqual(pol('market_maker_rhythm_pit').factorCheckArmActivate, ['mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', ARM, 'mm_thin_main_blocks', 'mm_small_bundle_share_high', 'mm_early_huge_block_buy']);
  for (const t of PTR.POINT_TYPES) {
    if (ON.includes(t.id)) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('B2 真门层分派（普通做市币 policy）：案源值 → 拒 mm_dev_partial_sell、三元组全真；越线/键缺席 → 过', () => {
  const rp = pol('market_maker_regular_pit');
  const hit = viaPolicy(rp, { [K_SELF]: 11.227520402985512, [K_HOLD]: 6.062861017612177 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ [K_SELF]: 10, [K_HOLD]: 5 }, { [K_SELF]: 10, [K_HOLD]: 7.51 }, {}]) {
    const ok = viaPolicy(rp, tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B3 链序：末位追加——前臂（mm_uniform_buy_amount）同命中时前臂领拒、本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
  const rp = pol('market_maker_regular_pit');
  const both = viaPolicy(rp, { buyAmountCoreRatio: 1.76, buyAmountCoreCount: 10, [K_SELF]: 11.23, [K_HOLD]: 6.06 });
  assert.strictEqual(both.reason, 'mm_uniform_buy_amount');
  assert.ok(both.arms.includes(ARM) && both.arms.includes('mm_uniform_buy_amount'));
  const only = viaPolicy(rp, { buyAmountCoreRatio: 2.5, buyAmountCoreCount: 20, [K_SELF]: 11.23, [K_HOLD]: 6.06 });
  assert.strictEqual(only.reason, ARM);
  assert.deepStrictEqual(only.arms, [ARM]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别 / 命中；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [K_SELF]: 11.227520402985512, [K_HOLD]: 6.062861017612177 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (52)], ARM);
  assert.strictEqual(ids[ids.length - (51)], 'mm_no_buyer_after_first_wave');
  const g = row(r);
  assert.strictEqual(g.label, '参与结构·dev 自买仓已部分减持（留存 50%~75%）');
  assert.ok(g.value.includes('11.23%') && g.value.includes('6.06%') && g.value.includes('54%'), g.value);
  assert.ok(g.line.includes('devSelfBuySupplyPct >= 7.5') && g.line.includes('devHoldSupplyPct >= 6') && g.line.includes('devHoldSupplyPct > devSelfBuySupplyPct × 50%') && g.line.includes('做市系四类型'), g.line);
  assert.strictEqual(g.category, 'participation');
  assert.strictEqual(g.hit, true);
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板版本 ≥484 + 触发层条件不含新键', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_dev_partial_sell:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 484, `模板版本 ${v}`);
  for (const id of MM_TYPES) {
    const cond = PTR.POINT_TYPES.find((t) => t.id === id).condition;
    assert.ok(!cond.includes(K_SELF) || id === 'market_maker_rhythm_pit' || id === 'market_maker_low_pit', `${id} 触发层条件不得新增键`);
  }
});
check('C3 接线源码锁：FP 常量/臂函数/门行/类别/门码/onlyHits/buildFactorGates/导出；注册表激活四类型', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP183';") && fp.includes('function armMmDevPartialSell(tf)'));
  assert.ok(fp.includes('const MM_DEV_PARTIAL_SELL_MIN_SELFBUY_PCT = 7.5;') && fp.includes('const MM_DEV_PARTIAL_SELL_MIN_HOLD_PCT = 6;'));
  assert.ok(fp.includes("id: 'mm_dev_partial_sell', label: '参与结构·dev 自买仓已部分减持（留存 50%~75%）',"));
  assert.ok(fp.includes("mm_dev_partial_sell: 'participation'") && fp.includes("mm_dev_partial_sell: ['mm_dev_partial_sell']"));
  assert.ok(fp.includes('...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes('MM_DEV_PARTIAL_SELL_MIN_SELFBUY_PCT, MM_DEV_PARTIAL_SELL_MIN_HOLD_PCT, MM_DEV_PARTIAL_SELL_MIN_RETAIN_PCT, MM_DEV_PARTIAL_SELL_MAX_RETAIN_PCT, MM_DEV_PARTIAL_SELL_EPS_PCT, armMmDevPartialSell,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.strictEqual((rsrc.match(/'mm_dev_partial_sell'/g) || []).length, 9, '注册表带引号臂码恰 9 处（做市系 + T429 新两类型 + 新类型继承 organic 11 臂；卖点早买空 FP 臂）');
  assert.ok(rsrc.includes("'mm_micro_bundle_streak', 'mm_first_block_small_bundle', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_thin_main_blocks', 'mm_small_bundle_share_high'],"));
  assert.ok(rsrc.includes("'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"));
  assert.ok(rsrc.includes("factorCheckArmActivate: ['mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low'],"));
});

console.log(`\n_test_mm_dev_partial_sell: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
