#!/usr/bin/env node
'use strict';
// P-20261222-0400-reg-exempt-top1 零 DB 零网络单测（FP161 / PT302 / SPT8 不变）：
//   market_maker_regular_pit 显式激活臂 mm_reg_act15s_overheated 增加单因子豁免分支：
//   命中 = actTotalBnb15s >= 3.9668898916079063 AND (top1HolderSupplyPct 缺席/非有限 OR > 3.9)
//   豁免 = top1HolderSupplyPct 有限且 <= 3.9（筹码分散型高换手）
//   恰线 3.9 豁免、3.91 拦；null/undefined/NaN/±Infinity/字符串/缺键不豁免保持拦截；零新 FA 键。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));

const ARM = 'mm_reg_act15s_overheated';
const KEY15 = 'actTotalBnb15s';
const KEY_TOP1 = 'top1HolderSupplyPct';
const MIN_BNB = 3.9668898916079063;
const EXEMPT_TOP1 = 3.9;
const TYPE_ID = 'market_maker_regular_pit';

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.error('  ✗ ' + name + ' → ' + e.message); }
}
const clean = () => ({
  pvp: { status: 'pass' }, activity: { level: 'mid' }, famous: { status: 'none' },
  tail: { status: 'none' }, domFall: { status: 'none' }, cd: {}, bd: {},
});
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const policyAllow = () => PTR.POINT_TYPES.find((t) => t.id === TYPE_ID).policy.factorCheckArmActivate;

console.log('A. 版本 / 常量 / 注册不变');
check('A1 版本 FP161 / PT302 / SPT8 不变；阈值常量单一来源 3.9668898916079063 与豁免线 3.9；门码/类别不变', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP161');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT302');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.MM_REG_ACT15S_OVERHEATED_MIN_BNB, MIN_BNB);
  assert.strictEqual(FP.MM_REG_ACT15S_OVERHEATED_EXEMPT_MAX_TOP1_SUPPLY_PCT, EXEMPT_TOP1);
  assert.strictEqual(typeof FP.armMmRegAct15sOverheated, 'function');
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.ok(policyAllow().includes(ARM), '普通做市币 policy 已激活本臂');
});
check('A2 零新 FA 键：top1HolderSupplyPct 已是既有 FA 键；源码未新增因子表键', () => {
  const fa = new FA({ fourmemeWs: { maxTrackedTokens: 10 }, maintainClassifierTracks: false }, { info() {}, warn() {}, error() {}, debug() {} });
  const keys = fa.getFactorKeys();
  assert.ok(keys.has(KEY_TOP1), 'top1HolderSupplyPct 既有键');
  assert.ok(keys.has(KEY15), 'actTotalBnb15s 既有键');
  const src = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(src.includes("const FACTOR_PREBUY_VERSION = 'FP161';"));
  assert.ok(src.includes("const MM_REG_ACT15S_OVERHEATED_EXEMPT_MAX_TOP1_SUPPLY_PCT = 3.9;"));
  assert.ok(src.includes('P-20261222-0400-reg-exempt-top1'));
});

console.log('B. 真值表与边界');
check('B1 恰线：top1=3.9 豁免（hit=false, exempt=true）；3.9001 / 3.91 / 4.18 拦（hit=true, exempt=false）', () => {
  const fn = FP.armMmRegAct15sOverheated;
  assert.deepStrictEqual(fn({ [KEY15]: 10, [KEY_TOP1]: 3.9 }), { hit: false, actTotalBnb15s: 10, top1HolderSupplyPct: 3.9, exempt: true });
  for (const v of [3.9001, 3.91, 4.18, 10]) {
    const r = fn({ [KEY15]: 10, [KEY_TOP1]: v });
    assert.strictEqual(r.hit, true, `top1=${v} 拦`);
    assert.strictEqual(r.exempt, false, `top1=${v} 不豁免`);
    assert.strictEqual(r.top1HolderSupplyPct, v);
  }
  for (const v of [0, 1.2, 2.5577, 3.7858, 3.9]) {
    const r = fn({ [KEY15]: 10, [KEY_TOP1]: v });
    assert.strictEqual(r.hit, false, `top1=${v} 豁免`);
    assert.strictEqual(r.exempt, true, `top1=${v} 豁免标记`);
  }
});
check('B2 原主阈值恰线仍生效：act15=MIN_BNB 命中；act15=3.9668 不命中；豁免与主条件都需 raw 命中', () => {
  const fn = FP.armMmRegAct15sOverheated;
  assert.deepStrictEqual(fn({ [KEY15]: MIN_BNB, [KEY_TOP1]: 4.0 }), { hit: true, actTotalBnb15s: MIN_BNB, top1HolderSupplyPct: 4.0, exempt: false });
  assert.deepStrictEqual(fn({ [KEY15]: MIN_BNB, [KEY_TOP1]: 3.9 }), { hit: false, actTotalBnb15s: MIN_BNB, top1HolderSupplyPct: 3.9, exempt: true });
  assert.deepStrictEqual(fn({ [KEY15]: 3.9668, [KEY_TOP1]: 4.0 }), { hit: false, actTotalBnb15s: 3.9668, top1HolderSupplyPct: 4.0, exempt: false });
  const r = fn({ [KEY15]: 3.9668, [KEY_TOP1]: 3.9 });
  assert.strictEqual(r.hit, false);
  assert.strictEqual(r.exempt, false, '主条件未命中时不算豁免');
});
check('B3 缺证据不豁免保持拦：top1 null/undefined/缺键/NaN/±Infinity/字符串/对象/数组 → hit=true', () => {
  const fn = FP.armMmRegAct15sOverheated;
  for (const tf of [
    { [KEY15]: 10 }, { [KEY15]: 10, [KEY_TOP1]: null }, { [KEY15]: 10, [KEY_TOP1]: undefined },
  ]) {
    const r = fn(tf);
    assert.strictEqual(r.hit, true, JSON.stringify(tf));
    assert.strictEqual(r.exempt, false);
    assert.strictEqual(r.top1HolderSupplyPct, null);
  }
  for (const v of [NaN, Infinity, -Infinity, '3.9', {}, [], true]) {
    const r = fn({ [KEY15]: 10, [KEY_TOP1]: v });
    assert.strictEqual(r.hit, true, `top1=${String(v)} 保持拦`);
    assert.strictEqual(r.exempt, false);
    assert.strictEqual(r.top1HolderSupplyPct, null);
  }
});
check('B4 act15 缺证据 fail-open 不命中：null/undefined/NaN/±Infinity/字符串/缺键', () => {
  const fn = FP.armMmRegAct15sOverheated;
  for (const tf of [null, undefined, {}, { [KEY_TOP1]: 3.9 }]) {
    const r = fn(tf);
    assert.strictEqual(r.hit, false);
    assert.strictEqual(r.exempt, false);
    assert.strictEqual(r.actTotalBnb15s, null);
  }
  for (const v of [null, undefined, NaN, Infinity, -Infinity, '5']) {
    const r = fn({ [KEY15]: v, [KEY_TOP1]: 3.9 });
    assert.strictEqual(r.hit, false);
    assert.strictEqual(r.exempt, false);
    assert.strictEqual(r.actTotalBnb15s, null);
  }
});

console.log('C. 门链评估 / 门行留痕');
check('C1 豁免放行：armAllow 激活本臂、act15>=阈值 ∧ top1=3.9 → pass=true，门行 hit=false activated=true blocked=false', () => {
  const r = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: { [KEY15]: 10, [KEY_TOP1]: 3.9 } });
  assert.strictEqual(r.pass, true);
  assert.strictEqual(r.reason, null);
  assert.deepStrictEqual(triple(r), [false, true, false]);
  assert.ok(!(r.arms || []).includes(ARM));
  const g = row(r);
  assert.strictEqual(g.label, '点位形态·临近买点成交过热');
  assert.ok(g.line.includes('NOT(top1HolderSupplyPct 有限 ∧ <=3.9%)'), g.line);
  assert.ok(g.line.includes('3.9669B'), g.line);
  assert.ok(g.value.includes('15s总成交额 10B'));
  assert.ok(g.value.includes('top1持仓占比 3.9%'));
  assert.ok(g.value.includes('筹码分散豁免'));
});
check('C2 非豁免拦截：top1=3.91 → pass=false reason=本臂，门行 hit/activated/blocked 全真；缺 top1 仍拦', () => {
  for (const tf of [{ [KEY15]: 10, [KEY_TOP1]: 3.91 }, { [KEY15]: 10 }, { [KEY15]: 10, [KEY_TOP1]: null }]) {
    const r = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: tf });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, ARM);
    assert.deepStrictEqual(triple(r), [true, true, true]);
  }
});
check('C3 未激活只展示：豁免与非豁免都 activated=false blocked=false；真实类型 policy 接线同口径', () => {
  const allow = policyAllow();
  const ex = FP.evaluateFactorPreBuy(clean(), { trendFactors: { [KEY15]: 10, [KEY_TOP1]: 3.9 } });
  assert.deepStrictEqual(triple(ex), [false, false, false]);
  const no = FP.evaluateFactorPreBuy(clean(), { trendFactors: { [KEY15]: 10, [KEY_TOP1]: 3.91 } });
  assert.deepStrictEqual(triple(no), [true, false, false]);
  const exP = FP.evaluateFactorPreBuy(clean(), { armAllow: allow, trendFactors: { [KEY15]: 10, [KEY_TOP1]: 3.9 } });
  assert.deepStrictEqual(triple(exP), [false, true, false]);
  assert.strictEqual(exP.pass, true);
  const noP = FP.evaluateFactorPreBuy(clean(), { armAllow: allow, trendFactors: { [KEY15]: 10, [KEY_TOP1]: 3.91 } });
  assert.deepStrictEqual(triple(noP), [true, true, true]);
  assert.strictEqual(noP.pass, false);
  assert.strictEqual(noP.reason, ARM);
});
check('C4 门行 value 顶部 top1=null/缺席显示 —，不误示豁免', () => {
  const r = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: { [KEY15]: 10 } });
  const g = row(r);
  assert.ok(g.value.includes('top1持仓占比 —'), g.value);
  assert.ok(!g.value.includes('筹码分散豁免'), g.value);
});

console.log('D. 页面镜像 / 版本锁 / 范围锁');
check('D1 信号页类别镜像 entry + 模板 ?v=516；注册表条件/卖侧/主包未改（PT302/SPT8）', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(js.includes(`${ARM}: 'entry'`));
  assert.ok(js.includes('top1HolderSupplyPct 有限且<=3.9'));
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=516'));
  assert.ok(!html.includes('experiment_signals.js?v=515'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT302';/.test(rsrc));
  assert.ok(rsrc.includes(`'${ARM}'`));
  const ssrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'), 'utf8');
  assert.ok(/const SELL_POINT_TYPE_VERSION = 'SPT8';/.test(ssrc));
});

console.log(`\n_test_reg_exempt_top1: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
