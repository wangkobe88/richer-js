#!/usr/bin/env node
'use strict';
// P-20261223-1340-hhr-price-vs-mean180-low · high_hold_retail 显式激活臂 hhr_price_vs_mean180_low（FP178 / PT326）
//   判据 = finite priceVsMean180Pct <= 1.56（拒；null/缺键/非有限 fail-open；与高端臂 high_hold_mean180_premium >12% 互补）
//   仅 high_hold_retail policy.factorCheckArmActivate 激活；零新 FA 键；主包/触发层零改动。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const ARM = 'hhr_price_vs_mean180_low';
const KEY = 'priceVsMean180Pct';
const ID = 'high_hold_retail';
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); }
}
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2 }], buyDerived: {}, cheatDerived: {} });
const row = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });

console.log('A. 常量 / 版本 / 注册 / 门行');
check('A1 版本 FP178 / PT326 / SPT8；常量 1.56；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.HHR_PRICE_VS_MEAN180_LOW_MAX_PCT, 1.56);
  assert.strictEqual(typeof FP.armHhrPriceVsMean180Low, 'function');
});
check('A2 注册：ACTIVATION_ONLY 首位 / GATE_ARM_CODES 首位 / 单码 / 类别 entry', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][6], ARM);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][5], 'organic_max_block_buy_wallets_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][2], 'quiet_hold_mcap_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][3], 'quiet_hold_top2_concentrated');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][4], 'hhr_weak_rebound_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][0], 'mm_early_launch_bundle_cluster_dom');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[6], ARM);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[5], 'organic_max_block_buy_wallets_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[2], 'quiet_hold_mcap_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[3], 'quiet_hold_top2_concentrated');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[4], 'hhr_weak_rebound_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], 'mm_early_launch_bundle_cluster_dom');
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
});
check('A3 真值表：<=1.56 命中（含恰线 1.56 / 0 / 负值）；>1.56 放过；null/缺键/NaN/非有限 fail-open', () => {
  for (const v of [1.56, 1.5599, 1, 0, -5]) {
    const r = FP.armHhrPriceVsMean180Low({ [KEY]: v });
    assert.strictEqual(r.hit, true, `v=${v}`);
    assert.strictEqual(r.priceVsMean180Pct, v);
  }
  for (const v of [1.5601, 1.57, 1.78, 12]) {
    const r = FP.armHhrPriceVsMean180Low({ [KEY]: v });
    assert.strictEqual(r.hit, false, `v=${v}`);
    assert.strictEqual(r.priceVsMean180Pct, v);
  }
  for (const tf of [{}, null, { [KEY]: null }, { [KEY]: undefined }, { [KEY]: NaN }, { [KEY]: Infinity }, { [KEY]: -Infinity }, { [KEY]: '1.56' }, { [KEY]: {} }]) {
    const r = FP.armHhrPriceVsMean180Low(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.priceVsMean180Pct, null);
  }
});
check('A4 buildFactorGates 门行：首行本臂；label/value/line/hit/category 形状正确', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 1.56 } });
  assert.strictEqual(r.gates[6].id, ARM);
  const g = row(r, ARM);
  assert.strictEqual(g.label, '点位形态·买点贴180秒均笔价无溢价动能');
  assert.ok(String(g.value).includes('1.56'), g.value);
  assert.ok(g.line.includes('priceVsMean180Pct <= 1.56') && g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.hit, true);
  assert.strictEqual(g.category, 'entry');
  assert.strictEqual(r.gates.length, 120);
});

console.log('B. 真 policy 激活 / 门三元组 / 其它类型不激活');
check('B1 HHR policy 20 臂；本臂在列；仅 HHR 激活', () => {
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.length, 20);
  assert.strictEqual(TYPE.policy.factorCheckArmActivate[0], ARM);
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [ID]);
});
check('B2 命中拒：priceVsMean180Pct=1.56 拒 reason=本臂；三元组 [true,true,true]', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 1.56 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.ok(r.arms.includes(ARM));
  assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
  assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked));
});
check('B3 放行：priceVsMean180Pct=1.57 不拦；缺键/null/NaN fail-open 不拦且读数 null', () => {
  for (const tf of [{ [KEY]: 1.57 }, {}, { [KEY]: null }, { [KEY]: NaN }]) {
    const r = viaReg(TYPE.policy, tf);
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
    assert.strictEqual(r.reason, null);
    const g = row(r, ARM);
    assert.strictEqual(g.hit, false);
    assert.strictEqual(g.activated, true);
    assert.strictEqual(g.blocked, false);
  }
});
check('B4 非目标类型不激活：organic/regular/HMCT/EPR policy 下 priceVsMean180Pct=-10 不拦', () => {
  for (const id of ['mm_early_organic_momentum', 'market_maker_regular_pit', 'high_momentum_cool_turnover', 'epr_absorption']) {
    const pol = R.POINT_TYPES.find((t) => t.id === id).policy;
    const r = viaReg(pol, { [KEY]: -10 });
    assert.strictEqual(r.pass, true, id);
    assert.ok(!r.arms.includes(ARM), id);
  }
});
check('B5 pruneInactiveArms：armed 仅 20 行；本臂首行 activated/blocked 真；缺键 hit=false 仍展示', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 1.56 } });
  assert.strictEqual(hit.pass, false);
  assert.strictEqual(hit.reason, ARM);
  assert.strictEqual(hit.gates.length, 20);
  assert.deepStrictEqual(triple(hit, ARM), [true, true, true]);
  const keep = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 1.57 } });
  assert.strictEqual(keep.pass, true);
  assert.deepStrictEqual(triple(keep, ARM), [false, true, false]);
});
check('B6 onlyHits 含本臂；未激活 allow 外不拦（非 armed 只展示）', () => {
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 0 } });
  assert.ok(hit.rawHits.includes(ARM));
  assert.strictEqual(hit.pass, true);
  assert.deepStrictEqual(triple(hit, ARM), [true, false, false]);
});

console.log('C. 镜像 / 源码锁 / 触发层与主包零改动');
check('C1 前端镜像类别 entry；模板 ?v=525', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?hhr_price_vs_mean180_low:\s*'entry'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
});
check('C2 源码锁：常量/臂函数/evalArm/onlyHits/门行/注册/导出', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const HHR_PRICE_VS_MEAN180_LOW_MAX_PCT = 1.56;'));
  assert.ok(fp.includes('function armHhrPriceVsMean180Low(tf)'));
  assert.ok(fp.includes("const hhrPriceVsMean180Low = evalArm('hhr_price_vs_mean180_low', () => armHhrPriceVsMean180Low(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (hhrPriceVsMean180LowCode.length) onlyHits.push(...hhrPriceVsMean180LowCode);'));
  assert.ok(fp.includes("id: 'hhr_price_vs_mean180_low', label: '点位形态·买点贴180秒均笔价无溢价动能'"));
  assert.ok(fp.includes("hhr_price_vs_mean180_low: ['hhr_price_vs_mean180_low']"));
  assert.ok(fp.includes("hhr_price_vs_mean180_low: 'entry'"));
  assert.ok(fp.includes('HHR_PRICE_VS_MEAN180_LOW_MAX_PCT, armHhrPriceVsMean180Low,'));
  const rs = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(rs.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rs.includes("factorCheckArmActivate: ['hhr_price_vs_mean180_low', 'high_hold_peak_dry'"));
  const codeOnly = rs.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'hhr_price_vs_mean180_low'/g) || []).length, 1, '注册表代码仅 HHR policy 1 处');
});

console.log(`\n_test_hhr_price_vs_mean180_low_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
