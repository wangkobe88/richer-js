#!/usr/bin/env node
'use strict';
// P-20261223-1340-confirm-smart-copy-circ-high · mm_early_confirm 显式激活臂 mm_early_smart_copy_circ_high（FP176 / PT324）
//   判据 = finite smartCopyWalletCircPct >= 4.274（拒；null/缺键/非有限 fail-open；名单缺失/空=0 不命中）
//   仅 mm_early_confirm policy.factorCheckArmActivate 激活；零新 FA 键；主包/触发层零改动。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const ARM = 'mm_early_smart_copy_circ_high';
const KEY = 'smartCopyWalletCircPct';
const ID = 'mm_early_confirm';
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
check('A1 版本 FP176 / PT324 / SPT8；常量 4.274；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT324');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.MM_EARLY_SMART_COPY_CIRC_HIGH_MIN_PCT, 4.274);
  assert.strictEqual(typeof FP.armMmEarlySmartCopyCircHigh, 'function');
});
check('A2 注册：ACTIVATION_ONLY 首位 / GATE_ARM_CODES 首位 / 单码 / 类别 participation', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES][0], ARM);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], ARM);
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 108);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 106);
});
check('A3 真值表：>=4.274 命中（含恰线 4.274/5/100）；<4.274 放过（含 0/名单空语义）；null/缺键/NaN/非有限 fail-open', () => {
  for (const v of [4.274, 4.2742, 5, 8, 100]) {
    const r = FP.armMmEarlySmartCopyCircHigh({ [KEY]: v });
    assert.strictEqual(r.hit, true, `v=${v}`);
    assert.strictEqual(r.smartCopyWalletCircPct, v);
  }
  for (const v of [0, 3.876, 4.2739]) {
    const r = FP.armMmEarlySmartCopyCircHigh({ [KEY]: v });
    assert.strictEqual(r.hit, false, `v=${v}`);
    assert.strictEqual(r.smartCopyWalletCircPct, v);
  }
  for (const tf of [{}, null, { [KEY]: null }, { [KEY]: undefined }, { [KEY]: NaN }, { [KEY]: Infinity }, { [KEY]: -Infinity }, { [KEY]: '4.274' }, { [KEY]: {} }]) {
    const r = FP.armMmEarlySmartCopyCircHigh(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.smartCopyWalletCircPct, null);
  }
});
check('A4 buildFactorGates 门行：首行本臂；label/value/line/hit/category 形状正确', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 4.274 } });
  assert.strictEqual(r.gates[0].id, ARM);
  const g = row(r, ARM);
  assert.strictEqual(g.label, '参与结构·单一聪明钱持仓集中过高');
  assert.ok(String(g.value).includes('4.274'), g.value);
  assert.ok(g.line.includes('smartCopyWalletCircPct >= 4.274') && g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.hit, true);
  assert.strictEqual(g.category, 'participation');
  assert.strictEqual(r.gates.length, 108);
});

console.log('B. 真 policy 激活 / 门三元组 / 其它类型不激活');
check('B1 mm_early_confirm policy 35 臂；本臂在列；仅该类型激活', () => {
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.length, 35);
  assert.ok(TYPE.policy.factorCheckArmActivate.includes(ARM));
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [ID]);
});
check('B2 命中拒：smartCopyWalletCircPct=4.274 拒 reason=本臂；三元组 [true,true,true]', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 4.274 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.ok(r.arms.includes(ARM));
  assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
  assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked));
});
check('B3 放行：smartCopyWalletCircPct=4.2739 不拦；缺键/null/NaN fail-open 不拦且读数 null', () => {
  for (const tf of [{ [KEY]: 4.2739 }, {}, { [KEY]: null }, { [KEY]: NaN }]) {
    const r = viaReg(TYPE.policy, tf);
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
    assert.strictEqual(r.reason, null);
    const g = row(r, ARM);
    assert.strictEqual(g.hit, false);
    assert.strictEqual(g.activated, true);
    assert.strictEqual(g.blocked, false);
  }
});
check('B4 非目标类型不激活：regular/organic/HMCT/HHR/EPR policy 下 smartCopyWalletCircPct=8 不拦', () => {
  for (const id of ['market_maker_regular_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'high_hold_retail', 'epr_absorption']) {
    const pol = R.POINT_TYPES.find((t) => t.id === id).policy;
    const r = viaReg(pol, { [KEY]: 8 });
    assert.strictEqual(r.pass, true, id);
    assert.ok(!r.arms.includes(ARM), id);
  }
});
check('B5 pruneInactiveArms：armed 仅 35 行；本臂首行 activated/blocked 真；缺键 hit=false 仍展示', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 4.274 } });
  assert.strictEqual(hit.pass, false);
  assert.strictEqual(hit.reason, ARM);
  assert.strictEqual(hit.gates.length, 35);
  assert.deepStrictEqual(triple(hit, ARM), [true, true, true]);
  const keep = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 4.2739 } });
  assert.strictEqual(keep.pass, true);
  assert.deepStrictEqual(triple(keep, ARM), [false, true, false]);
});
check('B6 onlyHits 含本臂；未激活 allow 外不拦（非 armed 只展示）', () => {
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 8 } });
  assert.ok(hit.rawHits.includes(ARM));
  assert.strictEqual(hit.pass, true);
  assert.deepStrictEqual(triple(hit, ARM), [true, false, false]);
});

console.log('C. 镜像 / 源码锁 / 触发层与主包零改动');
check('C1 前端镜像类别 participation；模板 ?v=525', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?mm_early_smart_copy_circ_high:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=525'));
});
check('C2 源码锁：常量/臂函数/evalArm/onlyHits/门行/注册/导出', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const MM_EARLY_SMART_COPY_CIRC_HIGH_MIN_PCT = 4.274;'));
  assert.ok(fp.includes('function armMmEarlySmartCopyCircHigh(tf)'));
  assert.ok(fp.includes("const mmEarlySmartCopyCircHigh = evalArm('mm_early_smart_copy_circ_high', () => armMmEarlySmartCopyCircHigh(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (mmEarlySmartCopyCircHighCode.length) onlyHits.push(...mmEarlySmartCopyCircHighCode);'));
  assert.ok(fp.includes("id: 'mm_early_smart_copy_circ_high', label: '参与结构·单一聪明钱持仓集中过高'"));
  assert.ok(fp.includes("mm_early_smart_copy_circ_high: ['mm_early_smart_copy_circ_high']"));
  assert.ok(fp.includes("mm_early_smart_copy_circ_high: 'participation'"));
  assert.ok(fp.includes('MM_EARLY_SMART_COPY_CIRC_HIGH_MIN_PCT, armMmEarlySmartCopyCircHigh,'));
  const rs = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(rs.includes("const POINT_TYPE_VERSION = 'PT324';"));
  assert.ok(rs.includes("factorCheckArmActivate: ['mm_early_smart_copy_circ_high', 'mm_heavy_sell_pressure'"));
  const codeOnly = rs.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'mm_early_smart_copy_circ_high'/g) || []).length, 1, '注册表代码仅 mm_early_confirm policy 1 处');
});

console.log(`\n_test_o_mm_early_smart_copy_circ_high_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
