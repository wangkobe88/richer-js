#!/usr/bin/env node
// 单测：P-20261222-0400 高点站住臂·开盘大买单薄弱门 high_hold_launch_big_buy_thin（FP178 / PT322）零 DB 零网络
//   - 判据：launchBigBuyBnb <= 1.01（FA 既有键：出生窗 90s 内单钱包累计买入 ≥0.19 BNB 的大户合计买入额，
//     出窗冻结永久属性）→ 触发帧当场拒；键缺失/null/undefined/NaN/Infinity/非数 fail-open 不命中；0=有证据零值命中
//   - 恰线 1.01 命中；1.011 放过；1.009 命中；空档 (0.9245, 1.0884) 掩码锁定
//   - 仅 high_hold_retail policy.factorCheckArmActivate 末位激活；其它类型不激活；触发层 condition 零改动
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'high_hold_launch_big_buy_thin';
const ID = 'high_hold_retail';
const ENTRY = PTR.POINT_TYPES.find((t) => t.id === ID);
const POLICY = ENTRY.policy;
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaPolicy = (tf, policy = POLICY) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;

console.log('A. armHighHoldLaunchBigBuyThin 真值表');
check('A1 常量 1.01；恰线 1.01 命中、1.009 命中、1.011/1.0101 放过', () => {
  assert.strictEqual(FP.HIGH_HOLD_LAUNCH_BIG_BUY_THIN_MAX_BNB, 1.01);
  assert.deepStrictEqual(FP.armHighHoldLaunchBigBuyThin({ launchBigBuyBnb: 1.01 }), { hit: true, launchBigBuyBnb: 1.01 });
  assert.deepStrictEqual(FP.armHighHoldLaunchBigBuyThin({ launchBigBuyBnb: 1.009 }), { hit: true, launchBigBuyBnb: 1.009 });
  assert.deepStrictEqual(FP.armHighHoldLaunchBigBuyThin({ launchBigBuyBnb: 1.011 }), { hit: false, launchBigBuyBnb: 1.011 });
  assert.deepStrictEqual(FP.armHighHoldLaunchBigBuyThin({ launchBigBuyBnb: 1.0101 }), { hit: false, launchBigBuyBnb: 1.0101 });
});
check('A2 案源分布值：0/0.1972/0.4982/0.725/0.9245 命中；1.0884/1.189/2.189/8.405 放过（空档掩码锁定）', () => {
  for (const v of [0, 0.1972, 0.4982, 0.55, 0.725, 0.9245]) {
    assert.strictEqual(FP.armHighHoldLaunchBigBuyThin({ launchBigBuyBnb: v }).hit, true, `hit v=${v}`);
  }
  for (const v of [1.0884, 1.189, 2.189, 3.3315, 5.8959, 8.405]) {
    assert.strictEqual(FP.armHighHoldLaunchBigBuyThin({ launchBigBuyBnb: v }).hit, false, `pass v=${v}`);
  }
  // 空档两侧掩码：<=1.01 命中、>1.01 放过
  assert.strictEqual(FP.armHighHoldLaunchBigBuyThin({ launchBigBuyBnb: 0.9245 }).hit, true);
  assert.strictEqual(FP.armHighHoldLaunchBigBuyThin({ launchBigBuyBnb: 1.0884 }).hit, false);
});
check('A3 键缺失 / null / undefined / NaN / Infinity / 字符串 → fail-open 不命中，读数 null', () => {
  for (const tf of [{}, null, undefined,
    { launchBigBuyBnb: null }, { launchBigBuyBnb: undefined },
    { launchBigBuyBnb: NaN }, { launchBigBuyBnb: Infinity }, { launchBigBuyBnb: -Infinity },
    { launchBigBuyBnb: '0.5' }, { launchBigBuyBnb: true }]) {
    const r = FP.armHighHoldLaunchBigBuyThin(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.launchBigBuyBnb, null, JSON.stringify(tf));
  }
});
check('A4 FA 既有键 launchBigBuyBnb 在探针键集内（零新 FA 键）', () => {
  const fa = new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
  assert.ok(fa.getFactorKeys().has('launchBigBuyBnb'));
});

console.log('B. 注册 / 真 policy / 门层三元组');
check('B1 HHR policy 21 臂（末位 hhr_weak_rebound_low）；其余 18 类型 policy 不含本臂', () => {
  const acts = POLICY.factorCheckArmActivate;
  assert.strictEqual(acts.length, 21);
  assert.strictEqual(acts[acts.length - 1], 'hhr_weak_rebound_low');
  assert.strictEqual(acts[acts.length - 2], 'high_hold_rise_concentration_low');
  assert.strictEqual(acts[acts.length - 3], ARM);
  assert.strictEqual(acts[acts.length - 4], 'high_hold_burst_wave_sell_heavy');
  for (const t of PTR.POINT_TYPES) {
    if (t.id === ID) continue;
    assert.ok(!((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM), t.id);
  }
});
check('B2 真 policy 经门层：1.01 命中拒 reason=high_hold_launch_big_buy_thin，三元组全真；1.011 放行 [false,true,false]', () => {
  const hit = viaPolicy({ launchBigBuyBnb: 1.01 });
  assert.deepStrictEqual([hit.pass, hit.reason], [false, ARM]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM) && hit.arms.includes(ARM));
  const miss = viaPolicy({ launchBigBuyBnb: 1.011 });
  assert.deepStrictEqual([miss.pass, miss.reason], [true, null]);
  assert.deepStrictEqual(triple(miss), [false, true, false]);
  const zero = viaPolicy({ launchBigBuyBnb: 0 });
  assert.deepStrictEqual([zero.pass, zero.reason], [false, ARM]);
  assert.deepStrictEqual(triple(zero), [true, true, true]);
  const nullKey = viaPolicy({ launchBigBuyBnb: null });
  assert.deepStrictEqual([nullKey.pass, nullKey.reason], [true, null]);
  assert.deepStrictEqual(triple(nullKey), [false, true, false]);
});
check('B3 非激活路径（无 armAllow / 其它类型 policy / pruneInactiveArms）：命中只展示不拦 activated=false', () => {
  const tf = { launchBigBuyBnb: 0.5 };
  const r0 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: tf });
  assert.deepStrictEqual([r0.pass, r0.reason], [true, null]);
  assert.deepStrictEqual(triple(r0), [true, false, false]);
  for (const tid of ['market_maker_regular_pit', 'mm_early_confirm', 'steady_trend_climb', 'normal', 'early_pullback_hold_refined']) {
    const r = viaPolicy(tf, pol(tid));
    assert.deepStrictEqual([r.pass, r.reason], [true, null], tid);
    assert.deepStrictEqual(triple(r), [true, false, false], tid);
  }
  const pruned = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(POLICY), trendFactors: tf, pruneInactiveArms: true });
  assert.deepStrictEqual([pruned.pass, pruned.reason], [false, ARM]);
  assert.deepStrictEqual(triple(pruned), [true, true, true]);
});
check('B4 门行 label / line / value / 类别 participation；未命中展示 —', () => {
  const r = viaPolicy({ launchBigBuyBnb: 0.9245 });
  const g = row(r);
  assert.strictEqual(g.category, 'participation');
  assert.strictEqual(g.label, '参与结构·开盘大买单薄弱');
  assert.ok(g.line.includes('launchBigBuyBnb <= 1.01'), g.line);
  assert.ok(g.line.includes('fail-open'), g.line);
  assert.ok(g.value.includes('0.9245'), g.value);
  const miss = viaPolicy({});
  assert.ok(row(miss).value.includes('—'));
});
check('B5 同帧多臂命中链序：本臂为 HHR 显式激活臂末位（前臂先拒，arms 含本臂）', () => {
  const r = viaPolicy({ postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, launchBigBuyBnb: 0.5 });
  assert.deepStrictEqual([r.pass, r.reason], [false, 'high_hold_peak_dry']);
  assert.ok(r.arms.includes(ARM));
  assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
});

console.log('C. 版本 / 注册末位 / 页面镜像 / 触发层零改动');
check('C1 版本 FP161 / PT303 / SPT8；常量导出 / 函数导出 / GATE_ARM_CODES / ACTIVATION_ONLY 末位', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP182');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT331');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(typeof FP.armHighHoldLaunchBigBuyThin, 'function');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-4)[0], ARM);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-3)[0], 'high_hold_rise_concentration_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-2)[0], 'hmct_sybil_cluster_thin');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-1)[0], 'hmct_chg30_overextended');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-4)[0], ARM);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-3)[0], 'high_hold_rise_concentration_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-2)[0], 'hmct_sybil_cluster_thin');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-1)[0], 'hmct_chg30_overextended');
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('C2 前端镜像 experiment_signals.js + 模板 ?v=516 + 源码接线锁（函数/evalArm/onlyHits/buildFactorGates/门行/导出）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'participation'`).test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('/static/js/experiment_signals.js?v=530'));
  assert.ok(!html.includes('/static/js/experiment_signals.js?v=517'));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP182';"));
  assert.ok(fp.includes('const HIGH_HOLD_LAUNCH_BIG_BUY_THIN_MAX_BNB = 1.01;'));
  assert.ok(fp.includes('function armHighHoldLaunchBigBuyThin(tf)'));
  assert.ok(fp.includes("const highHoldLaunchBigBuyThin = evalArm('high_hold_launch_big_buy_thin', () => armHighHoldLaunchBigBuyThin(opts.trendFactors || null));"));
  assert.ok(fp.includes('...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'high_hold_launch_big_buy_thin', label: '参与结构·开盘大买单薄弱',"));
  assert.ok(fp.includes("high_hold_launch_big_buy_thin: ['high_hold_launch_big_buy_thin'],"));
  assert.ok(fp.includes("high_hold_launch_big_buy_thin: 'participation',"));
  assert.ok(fp.includes('HIGH_HOLD_LAUNCH_BIG_BUY_THIN_MAX_BNB, armHighHoldLaunchBigBuyThin,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT331';/.test(rsrc));
  assert.ok(rsrc.includes("'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hhr_weak_rebound_low'],"));
});
check('C3 触发层零改动：HHR condition 不含 launchBigBuyBnb；policy 其余维度不变（skip/actFront pass/cheatCheck skip/buyPoint stuffingOnly）', () => {
  assert.ok(!ENTRY.condition.includes('launchBigBuyBnb'));
  assert.strictEqual(ENTRY.policy.factorCheckArms, 'skip');
  assert.strictEqual(ENTRY.policy.actFront, 'pass');
  assert.strictEqual(ENTRY.policy.cheatCheck, 'skip');
  assert.strictEqual(ENTRY.policy.buyPoint, 'stuffingOnly');
  // 全注册表只有 HHR 一处代码引用（注释外）
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'high_hold_launch_big_buy_thin'/g) || []).length, 1);
});

console.log(`\n_test_high_hold_launch_big_buy_thin: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
