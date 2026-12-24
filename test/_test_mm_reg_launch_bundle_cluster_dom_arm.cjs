#!/usr/bin/env node
'use strict';
// P-20261222-0400-reg-launch-bundle 普通做市币新增显式激活臂 mm_reg_launch_bundle_cluster_dom（FP178 / PT322）零 DB 零网络单测
//
// 判据 = FA 既有键 launchBundleClusterSharePct >= 25.2
//   （出生窗（首 tick 起 90s）内金额最大「同块首买簇」买入 BNB ÷ 出生窗总买入 BNB ×100；
//    高 = 早期买盘被单一捆绑簇独占、独立第二批买家接力少 → 拒）
// 键缺失 / null / 非有限数 → fail-open 不命中。
// 显式激活臂（ACTIVATION_ONLY）+ 不进常规臂链；仅 market_maker_regular_pit policy.factorCheckArmActivate 末位激活才拦。
// 触发判据仍保留 launchBundleClusterSharePct <= 40（「触发是触发、过滤是过滤」）：
//   25.2 <= x <= 40 由本臂拒；>40 仍由触发层排除；24.7 留集放行。
//
// 覆盖：
//   A. 版本 / 常量 / 注册 / 真值表（恰线 25.2、边界 25.19/25.21、观测空档 24.7）
//   B. 缺证据 fail-open（null/undefined/NaN/Infinity/-Infinity/字符串/对象/数组/缺键）
//   C. 激活范围（仅普通做市币 policy 末位；其它 18 类型零激活；常规臂链不拦；门行三元组 / pruneInactive）
//   D. 与触发判据 <= 40 不冲突（边界 25.2 / 40 / 40.01）
//   E. 门行形状 / 页面类别镜像 / 模板 ?v= / 源码接线锁

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'mm_reg_launch_bundle_cluster_dom';
const KEY = 'launchBundleClusterSharePct';
const TYPE_ID = 'market_maker_regular_pit';
const REGULAR = R.POINT_TYPES.find((t) => t.id === TYPE_ID);
const arm = FP.armMmRegLaunchBundleClusterDom;

function cleanSnapshot() {
  return { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} };
}
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf, extra = {}) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf, ...extra });
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };

console.log('A. 版本 / 常量 / 注册 / 真值表');
check('A1 版本 FP178 / PT322 / SPT8；阈值常量 25.2；臂函数导出；显式激活臂集与 GATE_ARM_CODES 末位', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.MM_REG_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT, 25.2);
  assert.strictEqual(typeof FP.armMmRegLaunchBundleClusterDom, 'function');
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-6)[0], ARM);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-5)[0], 'high_hold_launch_big_buy_thin');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-4)[0], 'high_hold_rise_concentration_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-3)[0], 'hmct_sybil_cluster_thin');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-2)[0], 'hmct_chg30_overextended');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-6)[0], ARM);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-5)[0], 'high_hold_launch_big_buy_thin');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-4)[0], 'high_hold_rise_concentration_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-3)[0], 'hmct_sybil_cluster_thin');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-2)[0], 'hmct_chg30_overextended');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'organized');
});
check('A2 真值表：>=25.2 命中（恰线 25.2 / 25.21 / 25.4 / 30 / 40）；25.19 / 24.7 / 24.5 不命中', () => {
  assert.deepStrictEqual(arm({ [KEY]: 25.2 }), { hit: true, launchBundleClusterSharePct: 25.2 });
  assert.deepStrictEqual(arm({ [KEY]: 25.4 }), { hit: true, launchBundleClusterSharePct: 25.4 });
  assert.deepStrictEqual(arm({ [KEY]: 24.7 }), { hit: false, launchBundleClusterSharePct: 24.7 });
  assert.strictEqual(arm({ [KEY]: 25.19 }).hit, false);
  assert.strictEqual(arm({ [KEY]: 25.21 }).hit, true);
  assert.strictEqual(arm({ [KEY]: 24.5 }).hit, false);
  assert.strictEqual(arm({ [KEY]: 30 }).hit, true);
  assert.strictEqual(arm({ [KEY]: 40 }).hit, true);
  for (const v of [25.2, 25.21, 25.4, 30, 40]) {
    const ev = viaReg(REGULAR.policy, { [KEY]: v });
    assert.deepStrictEqual([ev.pass, ev.reason], [false, ARM], `v=${v}`);
    assert.deepStrictEqual(triple(ev), [true, true, true], `v=${v}`);
  }
  for (const v of [24.5, 24.7, 25.19]) {
    const ev = viaReg(REGULAR.policy, { [KEY]: v });
    assert.deepStrictEqual([ev.pass, ev.reason], [true, null], `v=${v}`);
    assert.deepStrictEqual(triple(ev), [false, true, false], `v=${v}`);
  }
});
check('A3 缺证据 fail-open：null/undefined/NaN/Infinity/-Infinity/字符串/对象/数组/缺键一律不命中且读数 null', () => {
  for (const v of [null, undefined, NaN, Infinity, -Infinity, '30', '', {}, [], true]) {
    const r = arm({ [KEY]: v });
    assert.strictEqual(r.hit, false, String(v));
    assert.strictEqual(r.launchBundleClusterSharePct, null, String(v));
    const ev = viaReg(REGULAR.policy, { [KEY]: v });
    assert.deepStrictEqual([ev.pass, ev.reason], [true, null], String(v));
    assert.deepStrictEqual(triple(ev), [false, true, false], String(v));
    assert.ok(row(ev).value.includes('—'), String(v));
  }
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(arm(tf), { hit: false, launchBundleClusterSharePct: null });
    const ev = viaReg(REGULAR.policy, tf);
    assert.deepStrictEqual([ev.pass, ev.reason], [true, null]);
    assert.deepStrictEqual(triple(ev), [false, true, false]);
  }
});

console.log('B. 激活范围与门层三元组');
check('B1 仅 market_maker_regular_pit 激活：regular policy 末位追加；其它 18 类型均无本臂', () => {
  assert.ok(REGULAR);
  assert.deepStrictEqual(REGULAR.policy.factorCheckArmActivate.slice(-2), [ARM, 'mm_reg_chase_5s_high']);
  assert.strictEqual(REGULAR.policy.factorCheckArmActivate.length, 29);
  const activators = R.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(activators, [TYPE_ID]);
  for (const t of R.POINT_TYPES) {
    if (t.id === TYPE_ID) continue;
    assert.ok(!((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM), `${t.id} 不得激活本臂`);
  }
  assert.strictEqual(R.POINT_TYPES.length, 29);
});
check('B2 非激活类型命中条件也不拦（门行未激活/裁剪时不落）；全臂链默认路径命中只展示不拦', () => {
  const early = R.POINT_TYPES.find((t) => t.id === 'mm_early_confirm');
  const evEarly = viaReg(early.policy, { [KEY]: 30 }, { pruneInactiveArms: true });
  assert.deepStrictEqual([evEarly.pass, evEarly.reason], [true, null]);
  assert.ok(!evEarly.gates.some((g) => g.id === ARM), 'pruneInactive 下未激活臂不落门行');
  const evEarlyFull = viaReg(early.policy, { [KEY]: 30 }, { pruneInactiveArms: false });
  assert.deepStrictEqual(triple(evEarlyFull), [true, false, false]);
  // 常规全臂链（无 policy armAllow/add）：本臂为 ACTIVATION_ONLY，不进拦截集
  const evFull = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 30 } });
  assert.deepStrictEqual([evFull.pass, evFull.reason, evFull.arms], [true, null, []]);
  assert.deepStrictEqual(triple(evFull), [true, false, false]);
  assert.ok(evFull.rawHits.includes(ARM), 'rawHits 留痕');
});
check('B3 替换式 armed + pruneInactive：普通做市币真实 policy 下 28 门全激活，本臂末位；恰线拒/线外过/缺键过', () => {
  const opts = { ...engineOpts(REGULAR.policy), pruneInactiveArms: true };
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 25.2 } });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.strictEqual(hit.gates.length, 29);
  assert.strictEqual(hit.gates.slice(-1)[0].id, ARM);
  assert.ok(hit.gates.every((g) => g.activated === true));
  assert.deepStrictEqual([row(hit).hit, row(hit).activated, row(hit).blocked], [true, true, true]);
  assert.deepStrictEqual(hit.rawHits, [ARM]);
  for (const [v, hitExp] of [[25.19, false], [25.21, true], [24.7, false], [25.4, true], [40, true]]) {
    const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: v } });
    assert.deepStrictEqual([ev.pass, ev.reason], hitExp ? [false, ARM] : [true, null], `v=${v}`);
    assert.deepStrictEqual(triple(ev), [hitExp, true, hitExp], `v=${v}`);
  }
  const missing = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: {} });
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.deepStrictEqual(triple(missing), [false, true, false]);
});
check('B4 gateActivated 语义：仅 allow 含本臂时激活；armExempt 可撤；非 allow 路径不激活', () => {
  assert.strictEqual(FP.gateActivated(ARM, null, null, REGULAR.policy.factorCheckArmActivate), true);
  assert.strictEqual(FP.gateActivated(ARM, null, null, ['mm_heavy_sell_pressure']), false);
  assert.strictEqual(FP.gateActivated(ARM, null, new Set([ARM]), REGULAR.policy.factorCheckArmActivate), false);
  assert.strictEqual(FP.gateActivated(ARM, null, null), false);
});

console.log('C. 与触发判据 launchBundleClusterSharePct <= 40 不冲突');
check('C1 触发判据仍保留 <=40（未改）：25.2 / 40 仍可被分类触发，40.01 由触发层排除', () => {
  assert.ok(REGULAR.condition.includes(`${KEY} <= 40`), '触发判据必须仍含 <=40');
  const ev = new ConditionEvaluator();
  const clause = `${KEY} <= 40`;
  assert.strictEqual(ev.evaluate(clause, { [KEY]: 25.2 }), true);
  assert.strictEqual(ev.evaluate(clause, { [KEY]: 40 }), true);
  assert.strictEqual(ev.evaluate(clause, { [KEY]: 40.01 }), false);
  assert.strictEqual(ev.evaluate(clause, { [KEY]: 24.7 }), true);
});
check('C2 交集覆盖：(25.2, 40] 由本臂拒；24.7 留集放行；>40 触发层已排除（本臂即便原始命中也不参与分类）', () => {
  for (const v of [25.2, 25.4, 30, 40]) {
    const ev = viaReg(REGULAR.policy, { [KEY]: v });
    assert.deepStrictEqual([ev.pass, ev.reason], [false, ARM], `v=${v}`);
  }
  const keep = viaReg(REGULAR.policy, { [KEY]: 24.7 });
  assert.deepStrictEqual([keep.pass, keep.reason], [true, null]);
  // >40：触发层（<=40）不成立；arm 自身为纯 >=25.2 比较，但分类不会到达该臂
  const ev = new ConditionEvaluator();
  assert.strictEqual(ev.evaluate(`${KEY} <= 40`, { [KEY]: 40.01 }), false);
  assert.strictEqual(arm({ [KEY]: 40.01 }).hit, true);
});

console.log('D. 门行形状 / 页面镜像 / 模板 / 源码接线锁');
check('D1 门行 label/value/line/category/hit；缺键读数如实「—」', () => {
  const hit = viaReg(REGULAR.policy, { [KEY]: 25.2 });
  const g = row(hit);
  assert.strictEqual(g.label, '组织性协同·首买簇独占早期买盘');
  assert.strictEqual(g.category, 'organized');
  assert.ok(g.value.includes('25.2%'), g.value);
  assert.ok(g.line.includes(`${KEY} >= 25.2`), g.line);
  assert.ok(g.line.includes('首 tick 起 90s'), g.line);
  assert.ok(g.line.includes('fail-open'), g.line);
  assert.ok(g.line.includes('仅普通做市币'), g.line);
  assert.strictEqual(g.source, 'gate');
  assert.strictEqual(g.code, ARM);
  const miss = viaReg(REGULAR.policy, {});
  assert.ok(row(miss).value.includes('—'), row(miss).value);
  assert.strictEqual(row(miss).hit, false);
});
check('D2 信号页类别镜像与模板版本 ?v=517', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'organized'`).test(js));
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?mm_reg_launch_bundle_cluster_dom:\s*'organized'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
  assert.ok(!html.includes('experiment_signals.js?v=516'));
});
check('D3 源码接线：因子门臂函数/常量/evalArm/onlyHits/buildFactorGates/门行/类别/导出；router 仅 regular policy 1 处', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';"));
  assert.ok(fp.includes('const MM_REG_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT = 25.2;'));
  assert.ok(fp.includes('function armMmRegLaunchBundleClusterDom(tf)'));
  assert.ok(fp.includes("const mmRegLaunchBundleClusterDom = evalArm('mm_reg_launch_bundle_cluster_dom', () => armMmRegLaunchBundleClusterDom(opts.trendFactors || null));"));
  assert.ok(fp.includes('...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'mm_reg_launch_bundle_cluster_dom', label: '组织性协同·首买簇独占早期买盘',"));
  assert.ok(fp.includes("mm_reg_launch_bundle_cluster_dom: ['mm_reg_launch_bundle_cluster_dom'],"));
  assert.ok(fp.includes("mm_reg_launch_bundle_cluster_dom: 'organized'"));
  assert.ok(fp.includes("MM_REG_LAUNCH_BUNDLE_CLUSTER_DOM_MIN_PCT, armMmRegLaunchBundleClusterDom,"));
  assert.ok(fp.includes("'epr_first_block_pump', 'mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'mm_reg_chase_5s_high']);"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rsrc.includes("'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom', 'mm_reg_chase_5s_high'],"));
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'mm_reg_launch_bundle_cluster_dom'/g) || []).length, 1, '注册表代码仅 regular policy 1 处');
  // 触发判据/主包 P26/其它类型零改动
  assert.ok(rsrc.includes('condition: MM_REGULAR_PIT_CONDITION,'));
});

console.log(`\n_test_mm_reg_launch_bundle_cluster_dom_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
