#!/usr/bin/env node
'use strict';
// P-20261223-1340-organic-dev-selfbuy-high · mm_early_organic_momentum 显式激活臂 organic_dev_selfbuy_high（FP178 / PT326）
//   判据 = finite devSelfBuySupplyPct >= 7.5（拒；null/缺键/非有限 fail-open；7.49 fail-open 不拦）
//   仅 mm_early_organic_momentum（及 policy 逐字一致的未激活 mm_early_organic_absorption）policy 末位激活；
//   零新 FA 键；主包/触发层零改动。零 DB 零网络单测：node test/_test_organic_dev_selfbuy_high_arm.cjs
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const ARM = 'organic_dev_selfbuy_high';
const KEY = 'devSelfBuySupplyPct';
const ID = 'mm_early_organic_momentum';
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
check('A1 版本 FP178 / PT326 / SPT8；常量 7.5；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.ORGANIC_DEV_SELFBUY_HIGH_MIN_PCT, 7.5);
  assert.strictEqual(typeof FP.armOrganicDevSelfbuyHigh, 'function');
});
check('A2 注册：ACTIVATION_ONLY 首位 / GATE_ARM_CODES 首位 / 单码 / 类别 participation', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][1], 'quiet_hold_post_bigbuy_churn_high');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][2], 'quiet_hold_mcap_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][3], 'quiet_hold_top2_concentrated');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][4], 'hhr_weak_rebound_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][5], 'organic_max_block_buy_wallets_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][6], 'hhr_price_vs_mean180_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][7], 'hmct_holders_ex_dust_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][8], ARM);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[1], 'quiet_hold_post_bigbuy_churn_high');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[2], 'quiet_hold_mcap_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[3], 'quiet_hold_top2_concentrated');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[4], 'hhr_weak_rebound_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[5], 'organic_max_block_buy_wallets_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[6], 'hhr_price_vs_mean180_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[7], 'hmct_holders_ex_dust_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[8], ARM);
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
});
check('A3 真值表：>=7.5 命中（含恰线 7.5/8/100）；<7.5 放过；null/缺键/NaN/Infinity/字符串 fail-open', () => {
  for (const v of [7.5, 7.5001, 8, 9.1, 100]) {
    const r = FP.armOrganicDevSelfbuyHigh({ [KEY]: v });
    assert.strictEqual(r.hit, true, `v=${v}`);
    assert.strictEqual(r.devSelfBuySupplyPct, v);
  }
  for (const v of [0, 5, 7.49, 7.4999]) {
    const r = FP.armOrganicDevSelfbuyHigh({ [KEY]: v });
    assert.strictEqual(r.hit, false, `v=${v}`);
    assert.strictEqual(r.devSelfBuySupplyPct, v);
  }
  for (const tf of [{}, null, { [KEY]: null }, { [KEY]: undefined }, { [KEY]: NaN }, { [KEY]: Infinity }, { [KEY]: -Infinity }, { [KEY]: '7.5' }, { [KEY]: {} }]) {
    const r = FP.armOrganicDevSelfbuyHigh(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.devSelfBuySupplyPct, null);
  }
});
check('A4 buildFactorGates 门行：首行本臂；label/value/line/hit/category 形状正确', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 7.5 } });
  assert.strictEqual(r.gates[0].id, 'quiet_hold_post_bigbuy_churn_high');
  assert.strictEqual(r.gates[1].id, 'quiet_hold_mcap_low');
  assert.strictEqual(r.gates[2].id, 'quiet_hold_top2_concentrated');
  assert.strictEqual(r.gates[3].id, 'hhr_weak_rebound_low');
  assert.strictEqual(r.gates[4].id, 'mm_late_famous_sell_pending');
  assert.strictEqual(r.gates[5].id, 'organic_max_block_buy_wallets_low');
  assert.strictEqual(r.gates[6].id, 'hhr_price_vs_mean180_low');
  assert.strictEqual(r.gates[7].id, 'hmct_holders_ex_dust_low');
  assert.strictEqual(r.gates[8].id, ARM);
  const g = row(r, ARM);
  assert.strictEqual(g.label, '参与结构·dev开盘自买仓过重');
  assert.ok(String(g.value).includes('7.5'), g.value);
  assert.ok(g.line.includes('devSelfBuySupplyPct >= 7.5') && g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.hit, true);
  assert.strictEqual(g.category, 'participation');
  assert.strictEqual(r.gates.length, 120);
});

console.log('B. 真 policy 激活 / 门三元组 / 其它类型不激活');
check('B1 organic policy 13 臂（末位 organic_max_block_buy_wallets_low）；仅 organic 与逐字一致的未激活 absorption 激活', () => {
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.length, 13);
  assert.strictEqual(TYPE.policy.factorCheckArmActivate[11], ARM);
  assert.strictEqual(TYPE.policy.factorCheckArmActivate[12], 'organic_max_block_buy_wallets_low');
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, ['mm_early_organic_momentum', 'mm_early_organic_absorption']);
});
check('B2 命中拒：devSelfBuySupplyPct=7.5 拒 reason=本臂；三元组 [true,true,true]', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 7.5 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.ok(r.arms.includes(ARM));
  assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
  assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked));
});
check('B3 放行：devSelfBuySupplyPct=7.49 不拦；缺键/null/NaN fail-open 不拦且读数 null', () => {
  for (const tf of [{ [KEY]: 7.49 }, {}, { [KEY]: null }, { [KEY]: NaN }]) {
    const r = viaReg(TYPE.policy, tf);
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
    assert.strictEqual(r.reason, null);
    const g = row(r, ARM);
    assert.strictEqual(g.hit, false);
    assert.strictEqual(g.activated, true);
    assert.strictEqual(g.blocked, false);
  }
});
check('B4 非目标类型不激活：regular/HMCT/HHR/EPR policy 下 devSelfBuySupplyPct=9 不拦', () => {
  for (const id of ['market_maker_regular_pit', 'high_momentum_cool_turnover', 'high_hold_retail', 'epr_absorption']) {
    const pol = R.POINT_TYPES.find((t) => t.id === id).policy;
    const r = viaReg(pol, { [KEY]: 9 });
    assert.strictEqual(r.pass, true, id);
    assert.ok(!r.arms.includes(ARM), id);
  }
});
check('B5 pruneInactiveArms：armed 仅 12 行；本臂首行 activated/blocked 真；缺键 hit=false 仍展示', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 7.5 } });
  assert.strictEqual(hit.pass, false);
  assert.strictEqual(hit.reason, ARM);
  assert.strictEqual(hit.gates.length, 13);
  assert.deepStrictEqual(triple(hit, ARM), [true, true, true]);
  const keep = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 7.49 } });
  assert.strictEqual(keep.pass, true);
  assert.deepStrictEqual(triple(keep, ARM), [false, true, false]);
});
check('B6 onlyHits 含本臂；未激活 allow 外不拦（非 armed 只展示）', () => {
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 9 } });
  assert.ok(hit.rawHits.includes(ARM));
  assert.strictEqual(hit.pass, true);
  assert.deepStrictEqual(triple(hit, ARM), [true, false, false]);
});

console.log('C. 镜像 / 源码锁 / 触发层与主包零改动');
check('C1 前端镜像类别 participation；模板 ?v=525', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?organic_dev_selfbuy_high:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
});
check('C2 源码锁：常量/臂函数/evalArm/onlyHits/门行/注册/导出', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const ORGANIC_DEV_SELFBUY_HIGH_MIN_PCT = 7.5;'));
  assert.ok(fp.includes('function armOrganicDevSelfbuyHigh(tf)'));
  assert.ok(fp.includes("const organicDevSelfbuyHigh = evalArm('organic_dev_selfbuy_high', () => armOrganicDevSelfbuyHigh(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (organicDevSelfbuyHighCode.length) onlyHits.push(...organicDevSelfbuyHighCode);'));
  assert.ok(fp.includes("id: 'organic_dev_selfbuy_high', label: '参与结构·dev开盘自买仓过重'"));
  assert.ok(fp.includes("organic_dev_selfbuy_high: ['organic_dev_selfbuy_high']"));
  assert.ok(fp.includes("organic_dev_selfbuy_high: 'participation'"));
  assert.ok(fp.includes('ORGANIC_DEV_SELFBUY_HIGH_MIN_PCT, armOrganicDevSelfbuyHigh,'));
  const rs = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(rs.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rs.includes("'mm_post_peak_small_buy_dominant', 'organic_dev_selfbuy_high', 'organic_max_block_buy_wallets_low'],"));
  const codeOnly = rs.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'organic_dev_selfbuy_high'/g) || []).length, 2, '注册表代码 organic + absorption 各 1 处');
});

console.log(`\n_test_organic_dev_selfbuy_high_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
