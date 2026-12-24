#!/usr/bin/env node
'use strict';
// loop-20261221-0018Z base-arms 公共对照臂单测（FP150 / PT287）：
//   4 条未激活显式激活臂：
//     high_hold_net_buy_negative（tradesNetBuyRatioLongWin <= 0）
//     mm_early_post_peak_liq_high（postPeakLiqPct >= 56.8）
//     mm_early_micro_bundle_single（microBundleBlockStreak >= 1）
//     mm_reg_effective_buyers_thin（bundledEffBuyers300 <= 14 AND buyCount60s >= 1）
// 覆盖：真值表逐字对提案 condition（恰线/缺键/null/NaN/Infinity/非数 fail-open）、未进任何 policy、
// 门行 label/value/line/hit 三元组、类别映射、信号页镜像/模板版本/源码接线锁、各臂可独立激活/拆除。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const row = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };

const ARMS = ['high_hold_net_buy_negative', 'mm_early_post_peak_liq_high', 'mm_early_micro_bundle_single', 'mm_reg_effective_buyers_thin'];
const ARM_FNS = {
  high_hold_net_buy_negative: FP.armHighHoldNetBuyNegative,
  mm_early_post_peak_liq_high: FP.armMmEarlyPostPeakLiqHigh,
  mm_early_micro_bundle_single: FP.armMmEarlyMicroBundleSingle,
  mm_reg_effective_buyers_thin: FP.armMmRegEffectiveBuyersThin,
};
const CATS = {
  high_hold_net_buy_negative: 'dumping',
  mm_early_post_peak_liq_high: 'entry',
  mm_early_micro_bundle_single: 'organized',
  mm_reg_effective_buyers_thin: 'participation',
};
const BI = [undefined, null, NaN, Infinity, -Infinity, '0', '1', 'x', {}];
const ARM_KEY = {
  high_hold_net_buy_negative: 'tradesNetBuyRatioLongWin',
  mm_early_post_peak_liq_high: 'postPeakLiqPct',
  mm_early_micro_bundle_single: 'microBundleBlockStreak',
  mm_reg_effective_buyers_thin: 'bundledEffBuyers300',
};

const bad = (tf, k, v) => { const o = { ...tf }; if (v === undefined) delete o[k]; else o[k] = v; return o; };

check('A1 版本 FP150 / PT287；4 臂登记（显式激活/门码/类别/常量/导出）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP182');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT331');
  for (const a of ARMS) {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(a), a + ' 显式激活');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[a], [a]);
    assert.strictEqual(FP.factorGateCategory(a), CATS[a], a + ' 类别');
    assert.strictEqual(typeof ARM_FNS[a], 'function', a + ' 导出函数');
  }
  assert.strictEqual(FP.HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT, 15);
  assert.strictEqual(FP.MM_EARLY_POST_PEAK_LIQ_HIGH_MIN_PCT, 56.8);
  assert.strictEqual(FP.MM_EARLY_MICRO_BUNDLE_SINGLE_MIN_STREAK, 1);
  assert.strictEqual(FP.MM_REG_EFFECTIVE_BUYERS_THIN_MAX, 14);
  assert.strictEqual(FP.MM_REG_EFFECTIVE_BUYERS_THIN_MIN_BUY_COUNT_60S, 1);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 118);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 116);
});

check('A2 G1 激活面：三臂各仅目标类型激活；mm_early_micro_bundle_single 仍未进任何 policy（单变量对照）', () => {
  const want = {
    mm_early_post_peak_liq_high: 'mm_early_confirm',
    high_hold_net_buy_negative: 'high_hold_retail',
    mm_reg_effective_buyers_thin: 'market_maker_regular_pit',
  };
  for (const [a, tid] of Object.entries(want)) {
    const on = PTR.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(a)).map((t) => t.id);
    assert.deepStrictEqual(on, [tid], a + ' 仅由 ' + tid + ' 激活');
  }
  for (const t of PTR.POINT_TYPES) {
    const act = (t.policy && t.policy.factorCheckArmActivate) || [];
    assert.ok(!act.includes('mm_early_micro_bundle_single'), `${t.id} 不应激活未纳入 G1 的臂`);
  }
});

check('B1 high_hold_net_buy_negative：tradesNetBuyRatioLongWin <= 15（恰线 15 命中；正数略过；fail-open）', () => {
  const fn = FP.armHighHoldNetBuyNegative;
  assert.strictEqual(fn({ tradesNetBuyRatioLongWin: 15 }).hit, true, '恰线 15 命中');
  assert.strictEqual(fn({ tradesNetBuyRatioLongWin: -0.01 }).hit, true);
  assert.strictEqual(fn({ tradesNetBuyRatioLongWin: -100 }).hit, true);
  assert.strictEqual(fn({ tradesNetBuyRatioLongWin: 15.01 }).hit, false);
  assert.strictEqual(fn({ tradesNetBuyRatioLongWin: 16 }).hit, false);
  assert.strictEqual(fn(null).hit, false);
  for (const v of BI) {
    const r = fn(bad({}, 'tradesNetBuyRatioLongWin', v));
    assert.strictEqual(r.hit, false, `fail-open ${String(v)}`);
    assert.strictEqual(r.tradesNetBuyRatioLongWin, null);
  }
});

check('B2 mm_early_post_peak_liq_high：postPeakLiqPct >= 56.8（恰线命中；下方略过；null/非有限 fail-open）', () => {
  const fn = FP.armMmEarlyPostPeakLiqHigh;
  assert.strictEqual(fn({ postPeakLiqPct: 56.8 }).hit, true, '恰线 56.8 命中');
  assert.strictEqual(fn({ postPeakLiqPct: 56.81 }).hit, true);
  assert.strictEqual(fn({ postPeakLiqPct: 100 }).hit, true);
  assert.strictEqual(fn({ postPeakLiqPct: 56.79 }).hit, false);
  assert.strictEqual(fn({ postPeakLiqPct: 0 }).hit, false);
  assert.strictEqual(fn(null).hit, false);
  for (const v of BI) {
    const r = fn(bad({}, 'postPeakLiqPct', v));
    assert.strictEqual(r.hit, false, `fail-open ${String(v)}`);
    assert.strictEqual(r.postPeakLiqPct, null);
  }
});

check('B3 mm_early_micro_bundle_single：microBundleBlockStreak >= 1（恰线 1 命中；0 放行；fail-open）', () => {
  const fn = FP.armMmEarlyMicroBundleSingle;
  assert.strictEqual(fn({ microBundleBlockStreak: 1 }).hit, true, '恰线 1 命中');
  assert.strictEqual(fn({ microBundleBlockStreak: 2 }).hit, true);
  assert.strictEqual(fn({ microBundleBlockStreak: 0 }).hit, false);
  assert.strictEqual(fn(null).hit, false);
  for (const v of BI) {
    const r = fn(bad({}, 'microBundleBlockStreak', v));
    assert.strictEqual(r.hit, false, `fail-open ${String(v)}`);
    assert.strictEqual(r.microBundleBlockStreak, null);
  }
});

check('B4 mm_reg_effective_buyers_thin：bundledEffBuyers300 <= 14 AND buyCount60s >= 1（两条件均满足才命中；任一缺键/null/非有限 fail-open）', () => {
  const fn = FP.armMmRegEffectiveBuyersThin;
  assert.strictEqual(fn({ bundledEffBuyers300: 14, buyCount60s: 1 }).hit, true, '两恰线命中');
  assert.strictEqual(fn({ bundledEffBuyers300: 1, buyCount60s: 30 }).hit, true);
  assert.strictEqual(fn({ bundledEffBuyers300: 14, buyCount60s: 14 }).hit, true);
  assert.strictEqual(fn({ bundledEffBuyers300: 15, buyCount60s: 1 }).hit, false, '主因子过线');
  assert.strictEqual(fn({ bundledEffBuyers300: 14, buyCount60s: 0 }).hit, false, '证据门不过');
  assert.strictEqual(fn({ bundledEffBuyers300: 15, buyCount60s: 0 }).hit, false);
  assert.strictEqual(fn(null).hit, false);
  // 两键逐键缺失/null/NaN/Infinity/非数 → 整臂 fail-open
  for (const v of BI) {
    const a = fn(bad({ bundledEffBuyers300: 10, buyCount60s: 5 }, 'bundledEffBuyers300', v));
    assert.strictEqual(a.hit, false, `bundledEffBuyers300 fail-open ${String(v)}`);
    assert.strictEqual(a.bundledEffBuyers300, null);
    const b = fn(bad({ bundledEffBuyers300: 10, buyCount60s: 5 }, 'buyCount60s', v));
    assert.strictEqual(b.hit, false, `buyCount60s fail-open ${String(v)}`);
    assert.strictEqual(b.buyCount60s, null);
  }
  // 返回形状两键齐全
  assert.deepStrictEqual(fn({ bundledEffBuyers300: 12, buyCount60s: 7 }), { hit: true, bundledEffBuyers300: 12, buyCount60s: 7 });
});

check('C1 未激活只展示；armAllow 单臂激活才拦；各臂可独立拆（多臂同命中拆一臂其余仍拦）', () => {
  const tf = {
    tradesNetBuyRatioLongWin: -5,
    postPeakLiqPct: 60,
    microBundleBlockStreak: 1,
    bundledEffBuyers300: 10,
    buyCount60s: 5,
  };
  for (const id of ARMS) {
    const a = FP.evaluateFactorPreBuy(clean(), { trendFactors: tf });
    assert.deepStrictEqual([a.pass, a.reason], [true, null], id + ' 未激活放行');
    assert.deepStrictEqual(triple(a, id), [true, false, false], id + ' 门行未激活');
    const b = FP.evaluateFactorPreBuy(clean(), { armAllow: [id], trendFactors: tf });
    assert.strictEqual(b.pass, false, id + ' armAllow 激活拒');
    assert.strictEqual(b.reason, id, id + ' 拒因即该臂');
    assert.deepStrictEqual(triple(b, id), [true, true, true], id + ' 门行激活拦');
    const miss = FP.evaluateFactorPreBuy(clean(), { armAllow: [id], trendFactors: {} });
    assert.deepStrictEqual([miss.pass, miss.reason], [true, null]);
    assert.deepStrictEqual(triple(miss, id), [false, true, false]);
  }
  // 四臂同时激活；拆掉任一臂，其它臂命中仍拦，被拆臂单独成因时不再拦
  const all = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: tf });
  assert.strictEqual(all.pass, false);
  assert.ok(ARMS.every((a) => row(all, a).hit === true && row(all, a).blocked === true));
  for (const drop of ARMS) {
    const rest = ARMS.filter((a) => a !== drop);
    const one = drop === 'mm_reg_effective_buyers_thin' ? { bundledEffBuyers300: 14, buyCount60s: 1 } : { [ARM_KEY[drop]]: tf[ARM_KEY[drop]] };
    const onlyDropHit = FP.evaluateFactorPreBuy(clean(), { armAllow: rest, trendFactors: one });
    assert.deepStrictEqual([onlyDropHit.pass, onlyDropHit.reason], [true, null], `拆掉 ${drop} 后该条件不再拦`);
  }
  // 单键因果：只命中一项时拒因归属
  const single = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: { postPeakLiqPct: 56.8 } });
  assert.strictEqual(single.reason, 'mm_early_post_peak_liq_high');
  const single2 = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: { bundledEffBuyers300: 14, buyCount60s: 1 } });
  assert.strictEqual(single2.reason, 'mm_reg_effective_buyers_thin');
});

check('C2 门行 label / value / line / hit / category（键缺席值如实 —）', () => {
  const tf = { tradesNetBuyRatioLongWin: -5, postPeakLiqPct: 60, microBundleBlockStreak: 2, bundledEffBuyers300: 14, buyCount60s: 3 };
  const r = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: tf });
  const nb = row(r, 'high_hold_net_buy_negative');
  assert.strictEqual(nb.category, 'dumping');
  assert.strictEqual(nb.label, '卖压出货·高点净买比转负');
  assert.ok(nb.value.includes('-5%'), nb.value);
  assert.ok(nb.line.includes('tradesNetBuyRatioLongWin <= 15'), nb.line);
  const pl = row(r, 'mm_early_post_peak_liq_high');
  assert.strictEqual(pl.category, 'entry');
  assert.strictEqual(pl.label, '点位形态·早买无主导启动峰');
  assert.ok(pl.value.includes('60%'), pl.value);
  assert.ok(pl.line.includes('postPeakLiqPct >= 56.8'), pl.line);
  const mb = row(r, 'mm_early_micro_bundle_single');
  assert.strictEqual(mb.category, 'organized');
  assert.strictEqual(mb.label, '组织行为·早买单块小额捆绑');
  assert.ok(mb.value.includes('2'), mb.value);
  assert.ok(mb.line.includes('microBundleBlockStreak >= 1'), mb.line);
  const eb = row(r, 'mm_reg_effective_buyers_thin');
  assert.strictEqual(eb.category, 'participation');
  assert.strictEqual(eb.label, '参与结构·有效独立买家过少');
  assert.ok(eb.value.includes('14') && eb.value.includes('3'), eb.value);
  assert.ok(eb.line.includes('bundledEffBuyers300 <= 14') && eb.line.includes('buyCount60s >= 1'), eb.line);
  const miss = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: {} });
  for (const id of ARMS) assert.ok(row(miss, id).value.includes('—'), id + ' 缺键显示 —');
});

check('C3 G1 三臂经目标类型真 policy 各自拒、拆掉单臂即放行（独立可拆）', () => {
  const cases = [
    ['mm_early_confirm', 'mm_early_post_peak_liq_high', { postPeakLiqPct: 56.8 }],
    ['high_hold_retail', 'high_hold_net_buy_negative', { tradesNetBuyRatioLongWin: 0 }],
    ['market_maker_regular_pit', 'mm_reg_effective_buyers_thin', { bundledEffBuyers300: 14, buyCount60s: 1 }],
  ];
  for (const [tid, arm, tf] of cases) {
    const t = PTR.POINT_TYPES.find((x) => x.id === tid);
    const allow = t.policy.factorCheckArmActivate;
    const r = FP.evaluateFactorPreBuy(clean(), { armAllow: allow, trendFactors: tf });
    assert.strictEqual(r.pass, false, tid + '/' + arm + ' 应拒');
    assert.ok(r.arms.includes(arm), tid + ' 命中 ' + arm);
    assert.deepStrictEqual(triple(r, arm), [true, true, true], tid + '/' + arm + ' 门行三元组');
    const r2 = FP.evaluateFactorPreBuy(clean(), { armAllow: allow.filter((a) => a !== arm), trendFactors: tf });
    assert.ok(!(r2.arms || []).includes(arm), tid + '/' + arm + ' 拆掉后不拦');
    assert.strictEqual(row(r2, arm).hit, true, tid + '/' + arm + ' 门行仍命中');
    for (const other of PTR.POINT_TYPES) {
      if (other.id === tid) continue;
      const acts = (other.policy && other.policy.factorCheckArmActivate) || [];
      if (!acts.includes(arm)) {
        const r3 = FP.evaluateFactorPreBuy(clean(), { armAllow: acts, trendFactors: tf });
        assert.ok(!(r3.arms || []).includes(arm), other.id + ' 不应激活/拦 ' + arm);
      }
    }
  }
});

check('D1 信号页镜像 / 模板版本 / 源码接线锁', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  for (const a of ARMS) assert.ok(new RegExp(`${a}:\\s*'${CATS[a]}'`).test(js), 'js 镜像 ' + a);
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('/static/js/experiment_signals.js?v=530'));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP182';"));
  for (const fnName of ['armHighHoldNetBuyNegative', 'armMmEarlyPostPeakLiqHigh', 'armMmEarlyMicroBundleSingle', 'armMmRegEffectiveBuyersThin']) {
    assert.ok(fp.includes(`function ${fnName}(tf)`), '存在函数 ' + fnName);
  }
  assert.ok(fp.includes('...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes('HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT, armHighHoldNetBuyNegative,'));
  assert.ok(fp.includes('MM_EARLY_POST_PEAK_LIQ_HIGH_MIN_PCT, armMmEarlyPostPeakLiqHigh,'));
  assert.ok(fp.includes('MM_EARLY_MICRO_BUNDLE_SINGLE_MIN_STREAK, armMmEarlyMicroBundleSingle,'));
  assert.ok(fp.includes('MM_REG_EFFECTIVE_BUYERS_THIN_MAX, MM_REG_EFFECTIVE_BUYERS_THIN_MIN_BUY_COUNT_60S, armMmRegEffectiveBuyersThin,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT331';/.test(rsrc));
  assert.ok(rsrc.includes("'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"));  assert.ok(rsrc.includes("'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hhr_weak_rebound_low'],"));
  assert.ok(rsrc.includes("'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"));
});

console.log(`\n_test_loop0018_base_arms: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
