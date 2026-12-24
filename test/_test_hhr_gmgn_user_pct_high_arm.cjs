#!/usr/bin/env node
'use strict';
// P-20261224-0009Z-hhr-gmgn-user-pct-high · high_hold_retail 显式激活臂 hhr_gmgn_user_pct_high（FP179 / PT327）
//   判据 = finite gmgnUserPct >= 75（拒；null/缺键/非有限 fail-open）；仅 high_hold_retail policy 激活；零新 FA 键。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const ARM = 'hhr_gmgn_user_pct_high';
const KEY = 'gmgnUserPct';
const ID = 'high_hold_retail';
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); } }
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2 }], buyDerived: {}, cheatDerived: {} });
const row = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const engineOpts = (policy) => { const a = GL.resolveGateActivation(policy); const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) }; if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms; return o; };
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });

console.log('A. 常量 / 版本 / 注册 / 门行');
check('A1 版本 FP179 / PT327 / SPT8；常量 75；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP179');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT327');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.HHR_GMGN_USER_PCT_HIGH_MIN_PCT, 75);
  assert.strictEqual(typeof FP.armHhrGmgnUserPctHigh, 'function');
});
check('A2 注册：ACTIVATION_ONLY 首位 / GATE_ARM_CODES 首位 / 单码 / 类别 participation', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][0], ARM);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], ARM);
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
});
check('A3 真值表：>=75 命中（75/80/100）；<75 放过；null/缺键/NaN/非有限 fail-open', () => {
  for (const v of [75, 75.01, 100]) assert.strictEqual(FP.armHhrGmgnUserPctHigh({ [KEY]: v }).hit, true, `v=${v}`);
  for (const v of [74.99, 0, 50]) assert.strictEqual(FP.armHhrGmgnUserPctHigh({ [KEY]: v }).hit, false, `v=${v}`);
  for (const tf of [{}, null, { [KEY]: null }, { [KEY]: undefined }, { [KEY]: NaN }, { [KEY]: Infinity }, { [KEY]: -Infinity }, { [KEY]: '75' }, { [KEY]: {} }]) {
    const r = FP.armHhrGmgnUserPctHigh(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.gmgnUserPct, null);
  }
});
check('A4 buildFactorGates 门行：首行本臂；label/value/line/hit/category 形状正确', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 75 } });
  assert.strictEqual(r.gates[0].id, ARM);
  const g = row(r, ARM);
  assert.strictEqual(g.label, '参与结构·GMGN 路由用户持筹占比过高');
  assert.ok(String(g.value).includes('75'), g.value);
  assert.ok(g.line.includes('gmgnUserPct >= 75') && g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.hit, true);
  assert.strictEqual(g.category, 'participation');
});

console.log('B. 真 policy 激活 / 门三元组 / 其它类型不激活');
check('B1 HHR policy 21 臂；本臂列首；仅 HHR 激活', () => {
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.length, 21);
  assert.strictEqual(TYPE.policy.factorCheckArmActivate[0], ARM);
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [ID]);
});
check('B2 命中拒：gmgnUserPct=75 拒 reason=本臂；三元组 [true,true,true]', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 75 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.ok(r.arms.includes(ARM));
  assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
});
check('B3 放行：gmgnUserPct=74.99 不拦；缺键/null/NaN fail-open 不拦且读数 null', () => {
  for (const tf of [{ [KEY]: 74.99 }, {}, { [KEY]: null }, { [KEY]: NaN }]) {
    const r = viaReg(TYPE.policy, tf);
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
    assert.strictEqual(r.reason, null);
    const g = row(r, ARM);
    assert.strictEqual(g.hit, false);
    assert.strictEqual(g.activated, true);
    assert.strictEqual(g.blocked, false);
  }
});
check('B4 非目标类型不激活：organic/HMCT/confirm/EPR policy 下 gmgnUserPct=99 不拦（EPR 自有同源臂）', () => {
  for (const id of ['mm_early_organic_momentum', 'high_momentum_cool_turnover', 'mm_early_confirm', 'epr_absorption']) {
    const r = viaReg(R.POINT_TYPES.find((t) => t.id === id).policy, { [KEY]: 99 });
    assert.ok(!r.arms.includes(ARM), id);
    assert.notStrictEqual(r.reason, ARM, id);
  }
});
check('B5 pruneInactiveArms：armed 仅 21 行；本臂门行 activated/blocked 真；缺键 hit=false', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 75 } });
  assert.strictEqual(hit.pass, false);
  assert.strictEqual(hit.reason, ARM);
  assert.strictEqual(hit.gates.length, 21);
  assert.deepStrictEqual(triple(hit, ARM), [true, true, true]);
  const keep = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 74.99 } });
  assert.strictEqual(keep.pass, true);
  assert.deepStrictEqual(triple(keep, ARM), [false, true, false]);
});

console.log('C. 镜像 / 源码锁');
check('C1 前端镜像类别 participation；模板 ?v=528', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?hhr_gmgn_user_pct_high:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=528'));
});
check('C2 源码锁：常量/臂函数/evalArm/onlyHits/门行/注册/导出/政策', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const HHR_GMGN_USER_PCT_HIGH_MIN_PCT = 75;'));
  assert.ok(fp.includes('function armHhrGmgnUserPctHigh(tf)'));
  assert.ok(fp.includes("const hhrGmgnUserPctHigh = evalArm('hhr_gmgn_user_pct_high', () => armHhrGmgnUserPctHigh(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (hhrGmgnUserPctHighCode.length) onlyHits.push(...hhrGmgnUserPctHighCode);'));
  assert.ok(fp.includes("id: 'hhr_gmgn_user_pct_high', label: '参与结构·GMGN 路由用户持筹占比过高'"));
  assert.ok(fp.includes('HHR_GMGN_USER_PCT_HIGH_MIN_PCT, armHhrGmgnUserPctHigh,'));
  const rs = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(rs.includes("const POINT_TYPE_VERSION = 'PT327';"));
  assert.ok(rs.includes("factorCheckArmActivate: ['hhr_gmgn_user_pct_high', 'hhr_price_vs_mean180_low'"));
  const codeOnly = rs.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'hhr_gmgn_user_pct_high'/g) || []).length, 1, '注册表代码仅 HHR policy 1 处');
});
console.log(`\n_test_hhr_gmgn_user_pct_high_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
