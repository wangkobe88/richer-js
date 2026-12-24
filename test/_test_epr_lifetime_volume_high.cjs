#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0006-early-pullback-vol30 early_pullback_hold_refined 第 3 轮单测（零 DB 零网络）：
 *   显式激活臂（ACTIVATION_ONLY，仅 target policy 激活，与 C1+band 两臂共四臂）：
 *     epr_lifetime_volume_high = lifetimeTradeVolumeBnb >= 30（拒；保留严格 <30、无下限）
 *   A. 常量/版本/注册末位/类别
 *   B. 真值表与 fail-open
 *   C. 激活范围：仅 early_pullback_hold_refined（四臂）；其它 18 类型 policy 零变化
 *   D. armed/pruneInactive allow 模式：命中拒 / 未命中过 / 非激活类型不拦 / unknown-null 安全
 *   E. 页面镜像 / 模板版本 ?v=516 / 源码锁
 *   F. BacktestEngine triggerOnly 路径回归：门层 fireFactors 含完整 lifetimeTradeVolumeBnb
 *
 * 用法：node test/_test_epr_lifetime_volume_high.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const { BacktestEngine } = require(path.join(ROOT, 'src', 'trading-engine', 'implementations', 'BacktestEngine.js'));

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
async function checkAsync(name, fn) {
  try { await fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'epr_lifetime_volume_high';
const ARM_C1 = 'epr_gmgn_crowd_high';
const ARM_LOW = 'epr_launch_below_140';
const ARM_HIGH = 'epr_launch_above_240';
const ARMS4 = [ARM_C1, ARM_LOW, ARM_HIGH, ARM];
const ARM_FB = 'epr_first_block_pump';
const ARMS5 = [...ARMS4, ARM_FB];
const ARMS6 = ['epr_rebound_chase_5s_high', ...ARMS5];
const KEY = 'lifetimeTradeVolumeBnb';
const ID = 'early_pullback_hold_refined';
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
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
check('A1 版本 FP178 / PT322 / SPT8；阈值常量单一来源 30；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.EPR_LIFETIME_VOLUME_HIGH_THRESHOLD, 30);
  assert.strictEqual(typeof FP.armEprLifetimeVolumeHigh, 'function');
});
check('A2 注册末位：ACTIVATION_ONLY_ARM_CODES 末位 / GATE_ARM_CODES 末位 / 键值单码 / 类别 liquidity', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-8)[0], ARM);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-7)[0], ARM_FB);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-6)[0], 'mm_reg_launch_bundle_cluster_dom');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-5)[0], 'high_hold_launch_big_buy_thin');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-4)[0], 'high_hold_rise_concentration_low');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-3)[0], 'hmct_sybil_cluster_thin');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-2)[0], 'hmct_chg30_overextended');
  assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-11), [...ARMS5, 'mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'mm_late_famous_follow_crowd']);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-8)[0], ARM);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-7)[0], ARM_FB);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-6)[0], 'mm_reg_launch_bundle_cluster_dom');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-5)[0], 'high_hold_launch_big_buy_thin');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-4)[0], 'high_hold_rise_concentration_low');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-3)[0], 'hmct_sybil_cluster_thin');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-2)[0], 'hmct_chg30_overextended');
  assert.deepStrictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-11), [...ARMS5, 'mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'mm_late_famous_follow_crowd']);
  assert.strictEqual(FP.factorGateCategory(ARM), 'liquidity');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'liquidity');
});
check('A3 门行末位与形状：id/label/value/line/hit/category', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 30 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - 7], ARM);
  assert.strictEqual(ids[ids.length - 6], ARM_FB);
  assert.strictEqual(ids[ids.length - 5], 'mm_reg_launch_bundle_cluster_dom');
  assert.strictEqual(ids[ids.length - 4], 'high_hold_launch_big_buy_thin');
  assert.strictEqual(ids[ids.length - 3], 'high_hold_rise_concentration_low');
  assert.strictEqual(ids[ids.length - 2], 'hmct_sybil_cluster_thin');
  assert.strictEqual(ids[ids.length - 1], 'hmct_chg30_overextended');
  assert.strictEqual(ids[ids.length - 8], ARM_HIGH);
  assert.strictEqual(ids[ids.length - 9], ARM_LOW);
  assert.strictEqual(ids[ids.length - 10], ARM_C1);
  const g = row(r);
  assert.strictEqual(g.label, '活跃度·买入前全史交易总额过高（>=30 BNB）');
  assert.strictEqual(g.value, 30);
  assert.ok(g.line.includes(`${KEY} >= 30`), g.line);
  assert.strictEqual(g.category, 'liquidity');
  assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, true, true]);
});

console.log('B. 真值表与 fail-open');
check('B1 真值表：29.99 pass；30 hit；31 hit；0 与负值 pass（保留严格 <30、无下限）', () => {
  const cases = [
    [29.99, false],
    [30, true],
    [31, true],
    [100, true],
    [0, false],
    [-5, false],
  ];
  for (const [v, hitExp] of cases) {
    assert.deepStrictEqual(FP.armEprLifetimeVolumeHigh({ [KEY]: v }), { hit: hitExp, lifetimeTradeVolumeBnb: v }, `arm v=${v}`);
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(ev.pass, !hitExp, `ev pass v=${v}`);
    assert.deepStrictEqual(triple(ev), [hitExp, true, hitExp], `triple v=${v}`);
    if (hitExp) assert.strictEqual(ev.reason, ARM);
    else assert.strictEqual(ev.reason, null);
  }
});
check('B2 fail-open：null / undefined / NaN / Infinity / -Infinity / 字符串 / 对象 / 缺失键一律不拦且读数 null', () => {
  for (const v of [null, undefined, NaN, Infinity, -Infinity, '30', '100', '', {}, []]) {
    const r = FP.armEprLifetimeVolumeHigh({ [KEY]: v });
    assert.strictEqual(r.hit, false, `arm v=${String(v)}`);
    assert.strictEqual(r.lifetimeTradeVolumeBnb, null, `read v=${String(v)}`);
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(ev.pass, true, `ev pass v=${String(v)}`);
    assert.strictEqual(ev.reason, null, `ev reason v=${String(v)}`);
    const g = row(ev);
    assert.strictEqual(g.hit, false, `gate hit v=${String(v)}`);
    assert.strictEqual(g.value, null, `gate value v=${String(v)}`);
  }
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(FP.armEprLifetimeVolumeHigh(tf), { hit: false, lifetimeTradeVolumeBnb: null });
    const ev = viaReg(TYPE.policy, tf);
    assert.strictEqual(ev.pass, true);
    assert.strictEqual(row(ev).value, null);
  }
  const direct = FP.buildFactorGates({ famous: { trace: {}, reason: null } });
  const last = direct[direct.length - 7];
  assert.strictEqual(last.id, ARM);
  assert.strictEqual(direct[direct.length - 6].id, ARM_FB);
  assert.strictEqual(direct[direct.length - 5].id, 'mm_reg_launch_bundle_cluster_dom');
  assert.strictEqual(direct[direct.length - 4].id, 'high_hold_launch_big_buy_thin');
  assert.strictEqual(direct[direct.length - 3].id, 'high_hold_rise_concentration_low');
  assert.strictEqual(direct[direct.length - 2].id, 'hmct_sybil_cluster_thin');
  assert.strictEqual(direct[direct.length - 1].id, 'hmct_chg30_overextended');
  assert.strictEqual(last.value, null);
  assert.strictEqual(last.hit, false);
  const directHit = FP.buildFactorGates({ famous: { trace: {}, reason: null }, trendFactors: { [KEY]: 30 } });
  assert.strictEqual(directHit[directHit.length - 7].id, ARM);
  assert.strictEqual(directHit[directHit.length - 6].id, ARM_FB);
  assert.strictEqual(directHit[directHit.length - 5].id, 'mm_reg_launch_bundle_cluster_dom');
  assert.strictEqual(directHit[directHit.length - 4].id, 'high_hold_launch_big_buy_thin');
  assert.strictEqual(directHit[directHit.length - 3].id, 'high_hold_rise_concentration_low');
  assert.strictEqual(directHit[directHit.length - 2].id, 'hmct_sybil_cluster_thin');
  assert.strictEqual(directHit[directHit.length - 1].id, 'hmct_chg30_overextended');
  assert.strictEqual(directHit[directHit.length - 7].value, 30);
  assert.strictEqual(directHit[directHit.length - 7].hit, true);
});

console.log('C. 激活范围（仅 target policy）');
check('C1 仅 early_pullback_hold_refined 激活精确四臂顺序；target policy 其它维度原样；其余 18 类型零变化', () => {
  assert.deepStrictEqual(TYPE.policy, {
    factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    factorCheckArmActivate: ARMS6,
  });
  for (const arm of ARMS6) {
    const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(arm)).map((t) => t.id);
    assert.deepStrictEqual(on, [ID], `arm ${arm} 仅 target 激活`);
  }
  assert.strictEqual(R.POINT_TYPES.length, 29);
  for (const t of R.POINT_TYPES) {
    if (t.id === ID) continue;
    for (const arm of ARMS6) {
      assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(arm), `${t.id} 不应激活 ${arm}`);
    }
  }
  const act = GL.resolveGateActivation(TYPE.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, ARMS6);
  assert.strictEqual(act.af, 'pass');
  assert.strictEqual(act.cheat, 'skip');
  assert.strictEqual(act.bp, 'stuffingOnly');
  assert.strictEqual(GL.gateUsage(act).fp, true);
  assert.strictEqual(GL.gateUsage(act).af, false);
  assert.strictEqual(GL.gateUsage(act).cheat, false);
});
check('C2 非目标类型命中场景不拦：high_hold_retail / market_maker_regular_pit / normal 等 policy 下 30/100 不产生本臂拒', () => {
  for (const id of ['high_hold_retail', 'market_maker_regular_pit', 'normal', 'steady_trend_climb']) {
    for (const v of [30, 100]) {
      const r = viaReg(pol(id), { [KEY]: v });
      assert.notStrictEqual(r.reason, ARM, `${id} v=${v}`);
      assert.ok(!(r.arms || []).includes(ARM), `${id} v=${v}`);
    }
  }
});

console.log('D. armed / pruneInactive allow 模式');
check('D1 armed allow + pruneInactiveArms：30/100 拒 reason=ARM；仅本类型四门行在场；<30/缺键 pass', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  for (const v of [30, 100]) {
    const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: v } });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]], `v=${v}`);
    assert.strictEqual(hit.gates.length, 6);
    assert.deepStrictEqual(hit.gates.map((g) => g.id), ARMS6);
    assert.deepStrictEqual(hit.gates.map((g) => g.blocked), [false, false, false, false, true, false]);
    assert.deepStrictEqual(hit.rawHits, [ARM]);
  }
  const passEv = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 29.99 } });
  assert.deepStrictEqual([passEv.pass, passEv.reason], [true, null]);
  assert.strictEqual(passEv.gates.length, 6);
  assert.deepStrictEqual(passEv.gates.map((g) => g.blocked), [false, false, false, false, false, false]);
  const missing = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: {} });
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.strictEqual(missing.gates.length, 6);
  assert.deepStrictEqual(missing.gates.map((g) => g.value), ['5s涨幅 —', null, null, null, null, null]);
});
check('D2 未激活类型（含 armed 但 allow 不含本臂）：30/100 不拦且不因 prune 出错；unknown/null 安全', () => {
  for (const id of ['high_hold_retail', 'market_maker_regular_pit', 'normal']) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(pol(id)), trendFactors: { [KEY]: 100 }, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true, `${id} pass`);
    assert.ok(!r.gates.some((g) => g.id === ARM && g.blocked), `${id} 不拦`);
  }
  const other = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['wash_wallet_cluster'], trendFactors: { [KEY]: 30 }, pruneInactiveArms: true });
  assert.strictEqual(other.pass, true);
  assert.ok(!other.gates.some((g) => g.id === ARM));
  for (const tf of [{}, { [KEY]: null }, { [KEY]: 'x' }, { [KEY]: NaN }, { [KEY]: Infinity }, { [KEY]: -Infinity }, { unknownKey: 1 }]) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ARMS6, trendFactors: tf, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true);
  }
});

console.log('E. 页面镜像 / 模板 / 源码接线锁');
check('E1 信号页类别镜像与后端一致；模板版本 ?v=516', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'liquidity'`).test(js));
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?epr_lifetime_volume_high:\s*'liquidity'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
  assert.ok(!html.includes('experiment_signals.js?v=512'));
});
check('E2 源码接线：FP 常量/臂函数/evalArm/onlyHits/buildFactorGates/门行/导出；router 仅 target policy 追加', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const EPR_LIFETIME_VOLUME_HIGH_THRESHOLD = 30;'));
  assert.ok(fp.includes('function armEprLifetimeVolumeHigh(tf)'));
  assert.ok(fp.includes("const eprLifetimeVolumeHigh = evalArm('epr_lifetime_volume_high', () => armEprLifetimeVolumeHigh(opts.trendFactors || null));"));
  assert.ok(fp.includes('...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'epr_lifetime_volume_high', label: '活跃度·买入前全史交易总额过高（>=30 BNB）',"));
  assert.ok(fp.includes("epr_lifetime_volume_high: ['epr_lifetime_volume_high'],"));
  assert.ok(fp.includes("epr_lifetime_volume_high: 'liquidity'"));
  assert.ok(fp.includes('EPR_LIFETIME_VOLUME_HIGH_THRESHOLD, armEprLifetimeVolumeHigh,'));
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rsrc.includes("factorCheckArmActivate: ['epr_rebound_chase_5s_high', 'epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump'],"));
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'epr_lifetime_volume_high'/g) || []).length, 1, '注册表代码仅 target 1 处');
});

console.log('F. BacktestEngine triggerOnly 路径回归');
(async () => {
  const buildEngine = (fullFactors, calls) => {
    const triggerFactors = { currentPrice: 1, currentPriceBnb: 1e-8, earlyReturn: 0, age: 1, tradeCount: 5, tokenAgeSec: 100 };
    const e = Object.create(BacktestEngine.prototype);
    e._experimentId = 'exp-vol30-trigger-only';
    e._buyingTokens = new Set();
    e.metrics = { totalSignals: 0 };
    e._perf = { fireCalls: 0, fireBuild: 0, fireEval: 0, fireCheapBuild: 0, fireCheapEval: 0, fireCheapSkip: 0, fireFullBuild: 0, fireFullCount: 0 };
    e._factorAggregator = {
      buildFactorMap: () => { calls.full++; return fullFactors; },
      markBuyFire() {},
      getTokenState: () => ({}),
      clearBuyFire() {},
    };
    e._strategyEngine = {
      evaluate: (factors) => {
        calls.evalTrigger = factors;
        return { id: 's1', name: 'P33', condition: 'x', cards: 4,
          signalGate: { maxTriggers: 3, triggerCooldownSec: 30, fpRetry: 0, bpPassLevels: ['good', 'neutral'] } };
      },
      getAllStrategies: () => [],
    };
    e._signalGateReal = true;
    e._sgExcludedIds = null;
    e._signalGateExcludedIds = () => null;
    e._premiseEnabled = false;
    e._buySignalThrottle = { admit: () => ({ ok: true }) };
    e._classifyPointType = () => ({ type: ID, version: 'PT334', policy: TYPE.policy, snapshot: {} });
    e._gateLayerUnified = true;
    e._gateLayerEvaluate = async (addr, gateToken, faState, signalId, strategy, fireFactors) => {
      calls.fireFactors = fireFactors;
      const fpRes = FP.evaluateFactorPreBuy(cleanSnapshot(), {
        armAllow: GL.resolveGateActivation(TYPE.policy).fpActiveArms,
        trendFactors: fireFactors,
        pruneInactiveArms: true,
      });
      calls.fpResult = fpRes;
      // 外层门层桩：FP 通过时合成 reason 短路（本用例只验 fireFactors/FP 判定，不继续后续门/执行）
      return { pass: false, primary: { gate: 'fp', code: fpRes.pass ? '__test_stop_after_fp__' : fpRes.reason },
        reason: fpRes.pass ? '__test_stop_after_fp__' : fpRes.reason };
    };
    e._sgRecordTrigger = () => {};
    e._sgTriggerCount = () => 0;
    e._updateSignalMetadata = async () => {};
    e._fpRetryOnReject = async () => {};
    e._tokenMeta = new Map();
    e._writeBufferEnabled = true;
    e._writeBuffer = { addSignalInsert() {} };
    e.logger = { info() {}, warn() {}, error() {} };
    e._token = { token: '0xabc', chain: 'bsc', symbol: 'T', status: 'monitoring', strategyExecutions: { s1: { count: 0 } } };
    e._triggerFactors = triggerFactors;
    return e;
  };

  await checkAsync('F1 triggerOnly 触发后用完整因子表重建 fireFactors：lifetimeTradeVolumeBnb 非空且未被触发表裁掉（20 <30 pass）', async () => {
    const calls = { full: 0, evalTrigger: null, fireFactors: null, fpResult: null };
    const triggerFactors = { currentPrice: 1, currentPriceBnb: 1e-8, earlyReturn: 0, age: 1, tradeCount: 5, tokenAgeSec: 100 };
    const fullFactors = { ...triggerFactors, [KEY]: 20 };
    const e = buildEngine(fullFactors, calls);
    const triggerOut = { ...triggerFactors };
    assert.ok(!(KEY in triggerOut), '触发子集不含完整因子表键');
    const r = await BacktestEngine.prototype._evaluateBuyPath.call(e, e._token, triggerOut, {}, 1000, { triggerOnly: true });
    assert.strictEqual(r.success, false);
    assert.strictEqual(calls.evalTrigger, triggerOut, '触发评估用触发子集');
    assert.strictEqual(calls.full, 1, '触发后必重建完整因子表');
    assert.strictEqual(calls.fireFactors, fullFactors, '门层 fireFactors=完整因子表');
    assert.strictEqual(calls.fireFactors[KEY], 20, 'fireFactors 含完整 lifetimeTradeVolumeBnb 且非空');
    assert.strictEqual(calls.fpResult.pass, true);
    assert.strictEqual(calls.fpResult.reason, null);
    assert.deepStrictEqual(calls.fpResult.gates.map((g) => g.id), ARMS6);
    assert.deepStrictEqual(calls.fpResult.gates.map((g) => g.blocked), [false, false, false, false, false, false]);
  });
  await checkAsync('F2 triggerOnly fireFactors 含 lifetimeTradeVolumeBnb=30/45：epr_lifetime_volume_high 拒；29.99 放行', async () => {
    for (const [v, passExp] of [[30, false], [45, false], [29.99, true]]) {
      const calls = { full: 0, evalTrigger: null, fireFactors: null, fpResult: null };
      const triggerFactors = { currentPrice: 1, currentPriceBnb: 1e-8, earlyReturn: 0, age: 1, tradeCount: 5, tokenAgeSec: 100 };
      const fullFactors = { ...triggerFactors, [KEY]: v };
      const e = buildEngine(fullFactors, calls);
      const triggerOut = { ...triggerFactors };
      await BacktestEngine.prototype._evaluateBuyPath.call(e, e._token, triggerOut, {}, 1000, { triggerOnly: true });
      assert.strictEqual(calls.full, 1);
      assert.strictEqual(calls.fireFactors[KEY], v, `fireFactors KEY v=${v}`);
      assert.strictEqual(calls.fpResult.pass, passExp, `pass v=${v}`);
      assert.strictEqual(calls.fpResult.reason, passExp ? null : ARM, `reason v=${v}`);
      assert.deepStrictEqual(calls.fpResult.gates.map((g) => g.id), ARMS6);
      assert.deepStrictEqual(calls.fpResult.gates.map((g) => g.blocked), [false, false, false, false, !passExp, false]);
    }
  });
  console.log(`\n_test_epr_lifetime_volume_high: ${pass} passed, ${fail} failed`);
  process.exitCode = fail > 0 ? 1 : 0;
})();
