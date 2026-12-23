#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0400-hhr-rise-conc high_hold_retail 上涨腿涨幅分散臂单测（零 DB 零网络）：
 *   臂 high_hold_rise_concentration_low = riseConcentrationEndPct <= 50.1
 *   （FA 既有键 riseConcentrationEndPct（T290 终点切）；显式激活臂，
 *    仅 high_hold_retail policy.factorCheckArmActivate 末位激活）
 *   A. 常量/版本/注册末位/门行末位/类别
 *   B. 真值表与 fail-open（50.09 / 50.1 命中；50.11 / 50.101 放过；null/NaN/缺键）
 *   C. 激活范围：仅 high_hold_retail；其它类型零激活/零行为
 *   D. armed/pruneInactive allow 模式 + 门层链序（FP 在 TPA/AF/cheat/BP 前）
 *   E. 页面镜像 / 模板版本 ?v=516 / 源码接线锁 / 触发层零改动
 *
 * 用法：node test/_test_hhr_rise_concentration_low_arm.cjs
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

const ARM = 'high_hold_rise_concentration_low';
const KEY = 'riseConcentrationEndPct';
const ID = 'high_hold_retail';
const THRESHOLD = 50.1;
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
check('A1 版本 FP175 / PT322 / SPT8；阈值常量单一来源 50.1；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT, THRESHOLD);
  assert.strictEqual(typeof FP.armHighHoldRiseConcentrationLow, 'function');
});
check('A2 注册位置：ACTIVATION_ONLY 末位 / GATE_ARM_CODES 末位 / 键值单码 / 类别 entry', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-3)[0], ARM);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-4)[0], 'high_hold_launch_big_buy_thin');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-2)[0], 'hmct_sybil_cluster_thin');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-1)[0], 'hmct_chg30_overextended');
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 106);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 108);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-3)[0], ARM);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-2)[0], 'hmct_sybil_cluster_thin');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-1)[0], 'hmct_chg30_overextended');
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('A3 门行末位与形状：id/label/value/line/hit/category', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 50.09 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - 3], ARM);
  assert.strictEqual(ids[ids.length - 4], 'high_hold_launch_big_buy_thin');
  assert.strictEqual(ids[ids.length - 2], 'hmct_sybil_cluster_thin');
  assert.strictEqual(ids[ids.length - 1], 'hmct_chg30_overextended');
  const g = row(r);
  assert.strictEqual(g.label, '点位形态·上涨腿涨幅分散（多桶慢爬）');
  assert.strictEqual(g.value, 50.09);
  assert.ok(g.line.includes(`${KEY} <= ${THRESHOLD}%`), g.line);
  assert.strictEqual(g.category, 'entry');
  assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, true, true]);
});

console.log('B. 真值表与 fail-open');
check('B1 真值表：50.09 / 50.1 / 49.48 / 0 命中；50.11 / 50.101 / 50.82 / 51.51 / 100 放过', () => {
  const cases = [
    [49.48, true], [50.09, true], [50.1, true], [0, true],
    [50.101, false], [50.11, false], [50.82, false], [51.51, false], [100, false],
  ];
  for (const [v, hitExp] of cases) {
    assert.deepStrictEqual(FP.armHighHoldRiseConcentrationLow({ [KEY]: v }), { hit: hitExp, [KEY]: v }, `arm v=${v}`);
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(ev.pass, !hitExp, `ev pass v=${v}`);
    assert.strictEqual(ev.reason, hitExp ? ARM : null, `ev reason v=${v}`);
    assert.deepStrictEqual(triple(ev), [hitExp, true, hitExp], `triple v=${v}`);
  }
});
check('B2 阈值空档掩码：(49.48, 50.82) 空档内 50.1 与 50.09/49.48 同掩码；50.82 已放过（不误删 AGI）', () => {
  assert.ok(THRESHOLD > 49.48 && THRESHOLD < 50.82);
  for (const v of [49.48, 50.09, THRESHOLD]) {
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.deepStrictEqual([ev.pass, ev.reason], [false, ARM], `v=${v}`);
  }
  const keep = viaReg(TYPE.policy, { [KEY]: 50.82 });
  assert.deepStrictEqual([keep.pass, keep.reason], [true, null]);
});
check('B3 fail-open：null / undefined / NaN / Infinity / -Infinity / 字符串 / 对象 / 缺失键一律不拦且读数 null', () => {
  for (const v of [null, undefined, NaN, Infinity, -Infinity, '50', '30', '', {}, []]) {
    const r = FP.armHighHoldRiseConcentrationLow({ [KEY]: v });
    assert.strictEqual(r.hit, false, `arm v=${String(v)}`);
    assert.strictEqual(r[KEY], null, `arm read v=${String(v)}`);
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(ev.pass, true, `ev pass v=${String(v)}`);
    assert.strictEqual(ev.reason, null, `ev reason v=${String(v)}`);
    const g = row(ev);
    assert.strictEqual(g.hit, false, `gate hit v=${String(v)}`);
    assert.strictEqual(g.value, null, `gate value v=${String(v)}`);
  }
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(FP.armHighHoldRiseConcentrationLow(tf), { hit: false, [KEY]: null });
    const ev = viaReg(TYPE.policy, tf);
    assert.strictEqual(ev.pass, true);
    assert.strictEqual(row(ev).value, null);
  }
  const direct = FP.buildFactorGates({ famous: { trace: {}, reason: null } });
  const last = direct.find((g) => g.id === ARM);
  assert.ok(last);
  assert.strictEqual(last.value, null);
  assert.strictEqual(last.hit, false);
  const directHit = FP.buildFactorGates({ famous: { trace: {}, reason: null }, trendFactors: { [KEY]: 50.09 } });
  const hitRow = directHit.find((g) => g.id === ARM);
  assert.strictEqual(hitRow.value, 50.09);
  assert.strictEqual(hitRow.hit, true);
});

console.log('C. 激活范围（仅 target policy）');
check('C1 仅 high_hold_retail 激活；target policy 其它维度原样；其余 18 类型不激活', () => {
  assert.strictEqual(TYPE.policy.factorCheckArms, 'skip');
  assert.strictEqual(TYPE.policy.actFront, 'pass');
  assert.strictEqual(TYPE.policy.cheatCheck, 'skip');
  assert.strictEqual(TYPE.policy.buyPoint, 'stuffingOnly');
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.length, 19);
  assert.strictEqual(TYPE.policy.factorCheckArmActivate[16], PREV_ARM);
  assert.strictEqual(TYPE.policy.factorCheckArmActivate[17], 'high_hold_launch_big_buy_thin');
  assert.strictEqual(TYPE.policy.factorCheckArmActivate[18], ARM);
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [ID]);
  assert.strictEqual(R.POINT_TYPES.length, 27);
  for (const t of R.POINT_TYPES) {
    if (t.id === ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活 ${ARM}`);
  }
  const act = GL.resolveGateActivation(TYPE.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.ok(act.fpActiveArms.includes(ARM));
  assert.strictEqual(act.fpActiveArms.length, 19);
  assert.strictEqual(act.af, 'pass');
  assert.strictEqual(act.cheat, 'skip');
  assert.strictEqual(act.bp, 'stuffingOnly');
  assert.deepStrictEqual(GL.gateUsage(act), { fp: true, tpa: false, af: false, cheat: false, bp: true });
});
check('C2 非目标类型命中场景不拦：其它 pointType policy 下 50.09 不产生本臂拒/不激活', () => {
  for (const id of ['normal', 'market_maker_regular_pit', 'mm_early_confirm', 'early_pullback_hold_refined', 'market_maker_late_pit', 'steady_trend_climb']) {
    const r = viaReg(pol(id), { [KEY]: 50.09 });
    assert.notStrictEqual(r.reason, ARM, id);
    assert.ok(!(r.arms || []).includes(ARM), id);
    const g = row(r);
    if (g) {
      assert.strictEqual(g.activated, false, `${id} activated`);
      assert.strictEqual(g.blocked, false, `${id} blocked`);
    }
  }
});

console.log('D. armed / pruneInactive allow 模式 + 门层链序');
check('D1 armed allow + pruneInactiveArms：50.09 / 50.1 拒 reason=ARM；50.11 / 缺键 pass', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  for (const v of [49.48, 50.09, 50.1]) {
    const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: v } });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
    const g = hit.gates.find((x) => x.id === ARM);
    assert.deepStrictEqual([g.hit, g.activated, g.blocked, g.value], [true, true, true, v]);
    assert.deepStrictEqual(hit.rawHits, [ARM]);
  }
  for (const v of [50.101, 50.11, 50.82]) {
    const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: v } });
    assert.deepStrictEqual([miss.pass, miss.reason], [true, null]);
    const gm = miss.gates.find((x) => x.id === ARM);
    assert.deepStrictEqual([gm.hit, gm.activated, gm.blocked, gm.value], [false, true, false, v]);
  }
  const missing = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: {} });
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.strictEqual(missing.gates.find((x) => x.id === ARM).value, null);
});
check('D2 未激活类型（含 armed 但 allow 不含本臂）：50.09 不拦且不因 prune 出错；unknown/null 安全', () => {
  for (const id of ['normal', 'market_maker_regular_pit', 'mm_early_confirm']) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(pol(id)), trendFactors: { [KEY]: 50.09 }, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true, `${id} pass`);
    assert.ok(!r.gates.some((g) => g.id === ARM && g.blocked), `${id} 不拦`);
  }
  const other = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['wash_wallet_cluster'], trendFactors: { [KEY]: 50.09 }, pruneInactiveArms: true });
  assert.strictEqual(other.pass, true);
  assert.ok(!other.gates.some((g) => g.id === ARM));
  for (const tf of [{}, { [KEY]: null }, { [KEY]: 'x' }, { unknownKey: 1 }]) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true);
  }
});
check('D3 门层链序：FP 在 TPA/AF/cheat/BP 之前（FP 命中当帧拒 → 下游未到达）；FP 放行才轮到 BP', () => {
  assert.strictEqual(GL.GATE_CHAIN[0], 'fp');
  assert.ok(GL.GATE_CHAIN.indexOf('fp') < GL.GATE_CHAIN.indexOf('af'));
  assert.ok(GL.GATE_CHAIN.indexOf('fp') < GL.GATE_CHAIN.indexOf('cheat'));
  assert.ok(GL.GATE_CHAIN.indexOf('fp') < GL.GATE_CHAIN.indexOf('bp'));
  const activation = GL.resolveGateActivation(TYPE.policy);
  const prep = { ok: true, token: '0xtok', snapshot: {}, pull: { anchorTickCount: 12, capped: false }, meta: {} };
  const fpHit = { status: 'assessed', ...viaReg(TYPE.policy, { [KEY]: 50.09 }, { pruneInactiveArms: true }) };
  const downstreamReject = {
    af: { status: 'assessed', path: 'reject_low' },
    cheat: { status: 'assessed', grade: 'cheat', reasons: ['x'], unhealthyGrades: 0 },
    bp: { status: 'assessed', assessment: { bucket: 'poor', rule: 'stuffing_gate' }, passed: false },
  };
  const decHit = GL.decideGateLayer({
    activation, prep, fp: fpHit, tpa: null,
    af: downstreamReject.af, cheat: downstreamReject.cheat, bp: downstreamReject.bp,
    trendFactors: { [KEY]: 50.09 },
  });
  assert.strictEqual(decHit.pass, false);
  assert.deepStrictEqual(decHit.primary, { gate: 'fp', code: `factor_gate_${ARM}` });
  assert.strictEqual(decHit.sections.factorCheck.status, 'assessed');
  assert.strictEqual(decHit.sections.factorCheck.reason, ARM);
  assert.strictEqual(decHit.sections.buyPoint.status, 'not_reached');
  assert.strictEqual(decHit.faProjection && decHit.faProjection.blocked, 1);
  // FP 放行帧（50.82）→ 到达 BP；BP poor 拒为 primary（证明 FP 之后才是 BP）
  const fpPass = { status: 'assessed', ...viaReg(TYPE.policy, { [KEY]: 50.82 }, { pruneInactiveArms: true }) };
  const decPass = GL.decideGateLayer({
    activation, prep, fp: fpPass, tpa: null,
    af: downstreamReject.af, cheat: downstreamReject.cheat, bp: downstreamReject.bp,
    trendFactors: { [KEY]: 50.82 },
  });
  assert.strictEqual(decPass.sections.factorCheck.pass, true);
  assert.deepStrictEqual(decPass.primary, { gate: 'bp', code: 'bp_gate_assessment' });
  assert.strictEqual(decPass.pass, false);
  // 全过帧（BP neutral）→ pass
  const decOk = GL.decideGateLayer({
    activation, prep, fp: fpPass, tpa: null, af: null, cheat: null,
    bp: { status: 'assessed', assessment: { bucket: 'neutral', rule: 'gates_passed' }, passed: true },
    trendFactors: { [KEY]: 50.82 },
  });
  assert.strictEqual(decOk.pass, true);
  assert.strictEqual(decOk.primary, null);
});

console.log('E. 页面镜像 / 模板 / 源码接线锁 / 触发层零改动');
check('E1 信号页类别镜像与后端一致；模板版本 ?v=516', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'entry'`).test(js));
  assert.ok(/high_hold_rise_concentration_low:\s*'entry'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=525'));
});
check('E2 源码接线：FP 常量/臂函数/evalArm/onlyHits/buildFactorGates/门行/导出；router 仅 target policy', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT = 50.1;'));
  assert.ok(fp.includes('function armHighHoldRiseConcentrationLow(tf)'));
  assert.ok(fp.includes("const highHoldRiseConcentrationLow = evalArm('high_hold_rise_concentration_low', () => armHighHoldRiseConcentrationLow(opts.trendFactors || null));"));
  assert.ok(fp.includes('...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'high_hold_rise_concentration_low', label: '点位形态·上涨腿涨幅分散（多桶慢爬）',"));
  assert.ok(fp.includes("high_hold_rise_concentration_low: ['high_hold_rise_concentration_low'],"));
  assert.ok(fp.includes("high_hold_rise_concentration_low: 'entry'"));
  assert.ok(fp.includes('HIGH_HOLD_RISE_CONCENTRATION_LOW_MAX_PCT, armHighHoldRiseConcentrationLow,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(rsrc.includes("'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'],"));
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'high_hold_rise_concentration_low'/g) || []).length, 1, '注册表代码仅 target 1 处');
});
check('E3 触发层零改动：HHR 判据不含本键/本臂；主包 P27 未被本提案修改（两层同文仍成立）', () => {
  assert.ok(!TYPE.condition.includes(KEY));
  assert.ok(!TYPE.condition.includes(ARM));
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
  const legs = (PACK_DEFINITION.strategy && PACK_DEFINITION.strategy.buyLegs) || PACK_DEFINITION.buyLegs || [];
  const p27 = legs.find((l) => l.priority === 27 && l.pointType === ID);
  assert.ok(p27, '主包缺 P27 high_hold_retail 买腿');
  assert.strictEqual(p27.condition, TYPE.condition);
  assert.ok(!p27.condition.includes(KEY));
});

console.log(`\n_test_hhr_rise_concentration_low_arm: ${pass} passed, ${fail} failed`);
process.exitCode = fail > 0 ? 1 : 0;
