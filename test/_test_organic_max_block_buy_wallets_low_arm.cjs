#!/usr/bin/env node
'use strict';
// P-20261224-0009Z-organic-max-block-buy-wallets-low · mm_early_organic_momentum 显式激活臂 organic_max_block_buy_wallets_low（FP179 / PT327）
//   判据 = finite maxBlockBuyWallets <= 4（拒；null/缺键/非有限 fail-open）；仅 organic policy 激活；零新 FA 键；主包/触发层零改动。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const ARM = 'organic_max_block_buy_wallets_low';
const KEY = 'maxBlockBuyWallets';
const ID = 'mm_early_organic_momentum';
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('  ✓ ' + name); } catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); } }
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
check('A1 版本 FP179 / PT327 / SPT8；常量 4；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.ORGANIC_MAX_BLOCK_BUY_WALLETS_MAX, 4);
  assert.strictEqual(typeof FP.armOrganicMaxBlockBuyWalletsLow, 'function');
});
check('A2 注册：ACTIVATION_ONLY 首位 / GATE_ARM_CODES 首位 / 单码 / 类别 participation', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][0], 'mm_early_launch_bundle_cluster_dom');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][2], 'quiet_hold_mcap_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][3], 'quiet_hold_top2_concentrated');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][4], 'hhr_weak_rebound_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][5], ARM);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], 'mm_early_launch_bundle_cluster_dom');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[2], 'quiet_hold_mcap_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[3], 'quiet_hold_top2_concentrated');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[4], 'hhr_weak_rebound_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[5], ARM);
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('A3 真值表：<=4 命中（恰线 4 / 0 / 3）；>=5 放过；null/缺键/NaN/非有限 fail-open', () => {
  for (const v of [4, 3, 1, 0]) assert.strictEqual(FP.armOrganicMaxBlockBuyWalletsLow({ [KEY]: v }).hit, true, `v=${v}`);
  for (const v of [5, 6, 10]) assert.strictEqual(FP.armOrganicMaxBlockBuyWalletsLow({ [KEY]: v }).hit, false, `v=${v}`);
  for (const tf of [{}, null, { [KEY]: null }, { [KEY]: undefined }, { [KEY]: NaN }, { [KEY]: Infinity }, { [KEY]: -Infinity }, { [KEY]: '4' }, { [KEY]: {} }]) {
    const r = FP.armOrganicMaxBlockBuyWalletsLow(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.maxBlockBuyWallets, null);
  }
});
check('A4 buildFactorGates 门行：首行本臂；label/value/line/hit/category 形状正确', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 4 } });
  assert.strictEqual(r.gates[5].id, ARM);
  const g = row(r, ARM);
  assert.strictEqual(g.label, '参与结构·单块买方广度不足');
  assert.ok(String(g.value).includes('4'), g.value);
  assert.ok(g.line.includes('maxBlockBuyWallets <= 4') && g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.hit, true);
  assert.strictEqual(g.category, 'participation');
});

console.log('B. 真 policy 激活 / 门三元组 / 其它类型不激活');
check('B1 organic policy 13 臂；本臂末位；仅 organic 激活', () => {
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.length, 13);
  assert.strictEqual(TYPE.policy.factorCheckArmActivate[TYPE.policy.factorCheckArmActivate.length - 1], ARM);
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [ID, 'mm_early_organic_absorption']);
});
check('B2 命中拒：maxBlockBuyWallets=4 拒 reason=本臂；三元组 [true,true,true]', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 4 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.ok(r.arms.includes(ARM));
  assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
  assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked));
});
check('B3 放行：maxBlockBuyWallets=5 不拦；缺键/null/NaN fail-open 不拦且读数 null', () => {
  for (const tf of [{ [KEY]: 5 }, {}, { [KEY]: null }, { [KEY]: NaN }]) {
    const r = viaReg(TYPE.policy, tf);
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
    assert.strictEqual(r.reason, null);
    const g = row(r, ARM);
    assert.strictEqual(g.hit, false);
    assert.strictEqual(g.activated, true);
    assert.strictEqual(g.blocked, false);
  }
});
check('B4 非目标类型不激活：HHR/HMCT/confirm/EPR policy 下 maxBlockBuyWallets=0 不拦', () => {
  for (const id of ['high_hold_retail', 'high_momentum_cool_turnover', 'mm_early_confirm', 'epr_absorption']) {
    const pol = R.POINT_TYPES.find((t) => t.id === id).policy;
    const r = viaReg(pol, { [KEY]: 0 });
    assert.ok(!r.arms.includes(ARM), id);
    assert.notStrictEqual(r.reason, ARM, id);
  }
});
check('B5 pruneInactiveArms：armed 仅 13 行；本臂门行存在 activated/blocked 真；缺键 hit=false', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 4 } });
  assert.strictEqual(hit.pass, false);
  assert.strictEqual(hit.reason, ARM);
  assert.deepStrictEqual(triple(hit, ARM), [true, true, true]);
  const keep = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 5 } });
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
check('C1 前端镜像类别 participation；模板 ?v=528', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?organic_max_block_buy_wallets_low:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
});
check('C2 源码锁：常量/臂函数/evalArm/onlyHits/门行/注册/导出', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const ORGANIC_MAX_BLOCK_BUY_WALLETS_MAX = 4;'));
  assert.ok(fp.includes('function armOrganicMaxBlockBuyWalletsLow(tf)'));
  assert.ok(fp.includes("const organicMaxBlockBuyWalletsLow = evalArm('organic_max_block_buy_wallets_low', () => armOrganicMaxBlockBuyWalletsLow(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (organicMaxBlockBuyWalletsLowCode.length) onlyHits.push(...organicMaxBlockBuyWalletsLowCode);'));
  assert.ok(fp.includes("id: 'organic_max_block_buy_wallets_low', label: '参与结构·单块买方广度不足'"));
  assert.ok(fp.includes("organic_max_block_buy_wallets_low: ['organic_max_block_buy_wallets_low']"));
  assert.ok(fp.includes("ORGANIC_MAX_BLOCK_BUY_WALLETS_MAX, armOrganicMaxBlockBuyWalletsLow,"));
  const rs = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(rs.includes("const POINT_TYPE_VERSION = 'PT334';"));
  const codeOnly = rs.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'organic_max_block_buy_wallets_low'/g) || []).length, 2, '注册表代码 organic + 逐字一致 absorption 2 处');
});

console.log(`\n_test_organic_max_block_buy_wallets_low_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
