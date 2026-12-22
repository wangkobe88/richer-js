#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0350-hhr-tail-jump-165 high_hold_retail 尾段突刺臂单测（阈值 16.5）（零 DB 零网络）：
 *   臂 high_hold_tail_jump = riseLegTailJumpSharePct >= 16.5（ACTIVATION_ONLY，仅 high_hold_retail policy 激活）
 *   案例：实盘 8cff9449 YUKI 0xe41f…7777 二买 fire 帧 riseLegTailJumpSharePct=29.76（买点前最后 3 秒完成
 *   整条上涨腿 29.76% 涨幅＝尾段突刺），买在历史峰值后下跌止损 −33.84%。
 *   A. 常量/版本/注册末位/门行末位/类别
 *   B. 真值表与 fail-open（null/undefined/NaN/Infinity/string/缺失）
 *   C. 激活范围：仅 high_hold_retail；其它类型零激活
 *   D. armed/pruneInactive allow 模式：命中拒 / 未命中过 / 非激活类型不拦 / unknown-null 安全
 *   E. 页面镜像 / 模板版本 / 接线源码锁
 *
 * 用法：node test/_test_hhr_tail_jump_arm.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'high_hold_tail_jump';
const KEY = 'riseLegTailJumpSharePct';
const ID = 'high_hold_retail';
const THRESHOLD = 16.5;
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
const PREV_ARM = 'high_hold_burst_wave_sell_heavy';
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2 }], buyDerived: {}, cheatDerived: {} });
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf, extra = {}) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf, ...extra });

console.log('A. 常量 / 版本 / 注册');
check('A1 版本 FP162 / PT304 / SPT8；阈值常量单一来源 16.5；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP162');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT304');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.HIGH_HOLD_TAIL_JUMP_MIN_PCT, THRESHOLD);
  assert.strictEqual(typeof FP.armHighHoldTailJump, 'function');
});
check('A2 注册位置：ACTIVATION_ONLY 末位 / GATE_ARM_CODES 末位 / 键值单码 / 类别 entry', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-1)[0], ARM);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 95);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 97);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-1)[0], ARM);
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('A3 门行末位与形状：id/label/value/line/hit/category', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 30 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - 1], ARM);
  assert.strictEqual(ids[ids.length - 2], 'epr_lifetime_volume_high');
  const g = row(r);
  assert.strictEqual(g.label, '点位形态·买点前最后3秒涨幅占比过高（尾段突刺）');
  assert.strictEqual(g.value, 30);
  assert.ok(g.line.includes(`${KEY} >= 16.5%`), g.line);
  assert.strictEqual(g.category, 'entry');
  assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, true, true]);
});

console.log('B. 真值表与 fail-open');
check('B1 真值表：16.49 不命中；16.5 / 27.5 / 29.76（案例值）/ 100 命中入点位形态', () => {
  assert.deepStrictEqual(FP.armHighHoldTailJump({ [KEY]: 16.49 }), { hit: false, tailSharePct: 16.49 });
  assert.deepStrictEqual(FP.armHighHoldTailJump({ [KEY]: 16.5 }), { hit: true, tailSharePct: 16.5 });
  assert.deepStrictEqual(FP.armHighHoldTailJump({ [KEY]: 27.5 }), { hit: true, tailSharePct: 27.5 });
  assert.deepStrictEqual(FP.armHighHoldTailJump({ [KEY]: 29.76 }), { hit: true, tailSharePct: 29.76 });
  assert.deepStrictEqual(FP.armHighHoldTailJump({ [KEY]: 100 }), { hit: true, tailSharePct: 100 });
  for (const v of [16.49, 16.5, 27.5, 29.76, 100]) {
    const hit = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(hit.pass, v < THRESHOLD, `v=${v}`);
    assert.deepStrictEqual(triple(hit), [v >= THRESHOLD, true, v >= THRESHOLD]);
  }
});
check('B2 fail-open：null / undefined / NaN / Infinity / -Infinity / 字符串 / 缺失键一律不拦且读数 null', () => {
  for (const v of [null, undefined, NaN, Infinity, -Infinity, '16.5', '30', '', {}, []]) {
    const r = FP.armHighHoldTailJump({ [KEY]: v });
    assert.strictEqual(r.hit, false, `arm v=${String(v)}`);
    assert.strictEqual(r.tailSharePct, null, `arm read v=${String(v)}`);
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(ev.pass, true, `ev pass v=${String(v)}`);
    assert.strictEqual(ev.reason, null, `ev reason v=${String(v)}`);
    const g = row(ev);
    assert.strictEqual(g.hit, false, `gate hit v=${String(v)}`);
    assert.strictEqual(g.value, null, `gate value v=${String(v)}`);
  }
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(FP.armHighHoldTailJump(tf), { hit: false, tailSharePct: null });
    const ev = viaReg(TYPE.policy, tf);
    assert.strictEqual(ev.pass, true);
    assert.strictEqual(row(ev).value, null);
  }
  const direct = FP.buildFactorGates({ famous: { trace: {}, reason: null } });
  const last = direct.find((g) => g.id === ARM);
  assert.ok(last);
  assert.strictEqual(last.value, null);
  assert.strictEqual(last.hit, false);
  const directHit = FP.buildFactorGates({ famous: { trace: {}, reason: null }, trendFactors: { [KEY]: 16.5 } });
  const hitRow = directHit.find((g) => g.id === ARM);
  assert.strictEqual(hitRow.value, 16.5);
  assert.strictEqual(hitRow.hit, true);
});

console.log('C. 激活范围（仅 target policy）');
check('C1 仅 high_hold_retail 激活；target policy 其它维度原样；其余 18 类型不激活', () => {
  assert.strictEqual(TYPE.policy.factorCheckArms, 'skip');
  assert.strictEqual(TYPE.policy.actFront, 'pass');
  assert.strictEqual(TYPE.policy.cheatCheck, 'skip');
  assert.strictEqual(TYPE.policy.buyPoint, 'stuffingOnly');
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.length, 18);
  assert.strictEqual(TYPE.policy.factorCheckArmActivate[16], PREV_ARM);
  assert.strictEqual(TYPE.policy.factorCheckArmActivate[17], ARM);
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [ID]);
  assert.strictEqual(R.POINT_TYPES.length, 19);
  for (const t of R.POINT_TYPES) {
    if (t.id === ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活 ${ARM}`);
  }
  const act = GL.resolveGateActivation(TYPE.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.ok(act.fpActiveArms.includes(ARM));
  assert.strictEqual(act.fpActiveArms.length, 18);
  assert.strictEqual(act.af, 'pass');
  assert.strictEqual(act.cheat, 'skip');
  assert.strictEqual(act.bp, 'stuffingOnly');
  assert.strictEqual(GL.gateUsage(act).fp, true);
  assert.strictEqual(GL.gateUsage(act).af, false);
  assert.strictEqual(GL.gateUsage(act).cheat, false);
});
check('C2 非目标类型命中场景不拦：其它 pointType policy 下 80 不产生本臂拒', () => {
  for (const id of ['normal', 'market_maker_regular_pit', 'mm_early_confirm', 'early_pullback_hold_refined', 'market_maker_late_pit']) {
    const r = viaReg(pol(id), { [KEY]: 80 });
    assert.notStrictEqual(r.reason, ARM, id);
    assert.ok(!(r.arms || []).includes(ARM), id);
  }
});

console.log('D. armed / pruneInactive allow 模式');
check('D1 armed allow + pruneInactiveArms：16.5/29.76 拒 reason=ARM；未命中/缺键 pass', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 29.76 } });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  const g = hit.gates.find((x) => x.id === ARM);
  assert.deepStrictEqual([g.hit, g.activated, g.blocked, g.value], [true, true, true, 29.76]);
  assert.deepStrictEqual(hit.rawHits, [ARM]);
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 16.49 } });
  assert.deepStrictEqual([miss.pass, miss.reason], [true, null]);
  const gm = miss.gates.find((x) => x.id === ARM);
  assert.deepStrictEqual([gm.hit, gm.activated, gm.blocked], [false, true, false]);
  const missing = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: {} });
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.strictEqual(missing.gates.find((x) => x.id === ARM).value, null);
});
check('D2 未激活类型（含 armed 但 allow 不含本臂）：100 不拦且不因 prune 出错；unknown/null 安全', () => {
  for (const id of ['normal', 'market_maker_regular_pit', 'mm_early_confirm']) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(pol(id)), trendFactors: { [KEY]: 100 }, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true, `${id} pass`);
    assert.ok(!r.gates.some((g) => g.id === ARM && g.blocked), `${id} 不拦`);
  }
  const other = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['wash_wallet_cluster'], trendFactors: { [KEY]: 100 }, pruneInactiveArms: true });
  assert.strictEqual(other.pass, true);
  assert.ok(!other.gates.some((g) => g.id === ARM));
  for (const tf of [{}, { [KEY]: null }, { [KEY]: 'x' }, { unknownKey: 1 }]) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true);
  }
});

console.log('E. 页面镜像 / 模板 / 源码接线锁');
check('E1 信号页类别镜像与后端一致；模板版本 ?v=517', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'entry'`).test(js));
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?high_hold_tail_jump:\s*'entry'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=517'));
});
check('E2 源码接线：FP 常量/臂函数/evalArm/onlyHits/buildFactorGates/门行/导出；router 仅 target policy', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const HIGH_HOLD_TAIL_JUMP_MIN_PCT = 16.5;'));
  assert.ok(fp.includes('function armHighHoldTailJump(tf)'));
  assert.ok(fp.includes("const highHoldTailJump = evalArm('high_hold_tail_jump', () => armHighHoldTailJump(opts.trendFactors || null));"));
  assert.ok(fp.includes('...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...highHoldTailJumpCode];'));
  assert.ok(fp.includes('eprLaunchAbove240, eprLifetimeVolumeHigh, highHoldTailJump, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'high_hold_tail_jump', label: '点位形态·买点前最后3秒涨幅占比过高（尾段突刺）',"));
  assert.ok(fp.includes("high_hold_tail_jump: ['high_hold_tail_jump'],"));
  assert.ok(fp.includes("high_hold_tail_jump: 'entry'"));
  assert.ok(fp.includes('HIGH_HOLD_TAIL_JUMP_MIN_PCT, armHighHoldTailJump,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(rsrc.includes("'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_tail_jump'],"));
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'high_hold_tail_jump'/g) || []).length, 1, '注册表代码仅 target 1 处');
  const fOnly = fp.replace(/\/\/.*$/gm, '');
  assert.strictEqual((fOnly.match(/high_hold_tail_jump/g) || []).length >= 5, true);
});

console.log(`\n_test_hhr_tail_jump_arm: ${pass} passed, ${fail} failed`);
process.exitCode = fail > 0 ? 1 : 0;
