#!/usr/bin/env node
'use strict';
/**
 * P-20261221-1450-early-pullback-opt-C1 early_pullback_hold_refined 因子优化单测（零 DB 零网络）：
 *   臂 epr_gmgn_crowd_high = gmgnUserPct >= 75（ACTIVATION_ONLY，仅 target policy 激活）
 *   A. 常量/版本/注册末位/门行末位/类别
 *   B. 真值表与 fail-open（null/undefined/NaN/Infinity/string/缺失）
 *   C. 激活范围：仅 early_pullback_hold_refined；其它类型零激活
 *   D. armed/pruneInactive allow 模式：命中拒 / 未命中过 / 非激活类型不拦 / unknown-null 安全
 *   E. 页面镜像 / 模板版本 / 接线源码锁
 *   F. BacktestEngine triggerOnly 路径回归：门层 fireFactors 含完整 gmgnUserPct
 *
 * 用法：node test/_test_epr_gmgn_crowd_high.cjs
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

const ARM = 'epr_gmgn_crowd_high';
const KEY = 'gmgnUserPct';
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
check('A1 版本 FP178 / PT322 / SPT8；阈值常量单一来源 75；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP181');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT329');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.EPR_GMGN_CROWD_HIGH_THRESHOLD, 75);
  assert.strictEqual(typeof FP.armEprGmgnCrowdHigh, 'function');
});
check('A2 注册位置：ACTIVATION_ONLY_ARM_CODES 倒数第三（后接两 band 臂）/ GATE_ARM_CODES 同 / 键值单码 / 类别 participation', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-10)[0], ARM);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 113);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 115);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-10)[0], ARM);
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('A3 门行末位与形状：id/label/value/line/hit/category', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 80 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (10)], ARM);
  assert.strictEqual(ids[ids.length - (9)], 'epr_launch_below_140');
  assert.strictEqual(ids[ids.length - (8)], 'epr_launch_above_240');
  assert.strictEqual(ids[ids.length - (7)], 'epr_lifetime_volume_high');
  assert.strictEqual(ids[ids.length - (6)], 'epr_first_block_pump');
  assert.strictEqual(ids[ids.length - (5)], 'mm_reg_launch_bundle_cluster_dom');
  assert.strictEqual(ids[ids.length - (4)], 'high_hold_launch_big_buy_thin');
  assert.strictEqual(ids[ids.length - (3)], 'high_hold_rise_concentration_low');
  assert.strictEqual(ids[ids.length - (2)], 'hmct_sybil_cluster_thin');
  assert.strictEqual(ids[ids.length - (1)], 'hmct_chg30_overextended');
  assert.strictEqual(ids[ids.length - (11)], 'mm_post_peak_small_buy_dominant');
  assert.deepStrictEqual(ids.slice(-10), ['epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump', 'mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended']);
  const g = row(r);
  assert.strictEqual(g.label, '参与结构·GMGN 聚合路由用户持筹占比过高');
  assert.strictEqual(g.value, 80);
  assert.ok(g.line.includes(`${KEY} >= 75`), g.line);
  assert.strictEqual(g.category, 'participation');
  assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, true, true]);
});

console.log('B. 真值表与 fail-open');
check('B1 真值表：74.99 不命中；75/100 命中入参与结构', () => {
  assert.deepStrictEqual(FP.armEprGmgnCrowdHigh({ [KEY]: 74.99 }), { hit: false, gmgnUserPct: 74.99 });
  assert.deepStrictEqual(FP.armEprGmgnCrowdHigh({ [KEY]: 75 }), { hit: true, gmgnUserPct: 75 });
  assert.deepStrictEqual(FP.armEprGmgnCrowdHigh({ [KEY]: 100 }), { hit: true, gmgnUserPct: 100 });
  for (const v of [74.99, 75, 100]) {
    const hit = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(hit.pass, v < 75, `v=${v}`);
    assert.deepStrictEqual(triple(hit), [v >= 75, true, v >= 75]);
  }
});
check('B2 fail-open：null / undefined / NaN / Infinity / -Infinity / 字符串 / 缺失键一律不拦且读数 null', () => {
  for (const v of [null, undefined, NaN, Infinity, -Infinity, '75', '80', '', {}, []]) {
    const r = FP.armEprGmgnCrowdHigh({ [KEY]: v });
    assert.strictEqual(r.hit, false, `arm v=${String(v)}`);
    assert.strictEqual(r.gmgnUserPct, null, `arm read v=${String(v)}`);
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(ev.pass, true, `ev pass v=${String(v)}`);
    assert.strictEqual(ev.reason, null, `ev reason v=${String(v)}`);
    const g = row(ev);
    assert.strictEqual(g.hit, false, `gate hit v=${String(v)}`);
    assert.strictEqual(g.value, null, `gate value v=${String(v)}`);
  }
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(FP.armEprGmgnCrowdHigh(tf), { hit: false, gmgnUserPct: null });
    const ev = viaReg(TYPE.policy, tf);
    assert.strictEqual(ev.pass, true);
    assert.strictEqual(row(ev).value, null);
  }
  // buildFactorGates 直接调用（无 trendFactors / 空 parts）不抛异常，末位门行 value=null
  const direct = FP.buildFactorGates({ famous: { trace: {}, reason: null } });
  const last = direct.find((g) => g.id === ARM);
  assert.ok(last);
  assert.strictEqual(last.value, null);
  assert.strictEqual(last.hit, false);
  const directHit = FP.buildFactorGates({ famous: { trace: {}, reason: null }, trendFactors: { [KEY]: 75 } });
  const hitRow = directHit.find((g) => g.id === ARM);
  assert.strictEqual(hitRow.value, 75);
  assert.strictEqual(hitRow.hit, true);
});

console.log('C. 激活范围（仅 target policy）');
check('C1 仅 early_pullback_hold_refined 激活；target policy 其它维度原样；其余 18 类型不激活', () => {
  assert.deepStrictEqual(TYPE.policy, {
    factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    factorCheckArmActivate: ['epr_rebound_chase_5s_high', ARM, 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump'],
  });
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [ID]);
  assert.strictEqual(R.POINT_TYPES.length, 28);
  for (const t of R.POINT_TYPES) {
    if (t.id === ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活 ${ARM}`);
  }
  const act = GL.resolveGateActivation(TYPE.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, ['epr_rebound_chase_5s_high', ARM, 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump']);
  assert.strictEqual(act.af, 'pass');
  assert.strictEqual(act.cheat, 'skip');
  assert.strictEqual(act.bp, 'stuffingOnly');
  assert.strictEqual(GL.gateUsage(act).fp, true);
  assert.strictEqual(GL.gateUsage(act).af, false);
  assert.strictEqual(GL.gateUsage(act).cheat, false);
});
check('C2 非目标类型命中场景不拦：high_hold_retail / normal 等 policy 下 80 不产生本臂拒', () => {
  for (const id of ['high_hold_retail', 'market_maker_regular_pit', 'normal', 'steady_trend_climb']) {
    const r = viaReg(pol(id), { [KEY]: 80 });
    assert.notStrictEqual(r.reason, ARM, id);
    assert.ok(!(r.arms || []).includes(ARM), id);
  }
});

console.log('D. armed / pruneInactive allow 模式');
check('D1 armed allow + pruneInactiveArms：75/100 拒 reason=ARM；仅本臂门行在场；未命中/缺键 pass', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  const hit75 = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 75 } });
  assert.deepStrictEqual([hit75.pass, hit75.reason, hit75.arms], [false, ARM, [ARM]]);
  assert.strictEqual(hit75.gates.length, 6);
  const g75 = hit75.gates.find((g) => g.id === ARM);
  assert.deepStrictEqual([g75.hit, g75.activated, g75.blocked, g75.value], [true, true, true, 75]);
  assert.deepStrictEqual(hit75.rawHits, [ARM]);
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 74.99 } });
  assert.deepStrictEqual([miss.pass, miss.reason], [true, null]);
  assert.strictEqual(miss.gates.length, 6);
  const gm = miss.gates.find((g) => g.id === ARM);
  assert.deepStrictEqual([gm.hit, gm.activated, gm.blocked], [false, true, false]);
  const missing = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: {} });
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.strictEqual(missing.gates.find((g) => g.id === ARM).value, null);
});
check('D2 未激活类型（含 armed 但 allow 不含本臂）：80 不拦且不因 prune 出错；unknown/null 安全', () => {
  // 非目标类型：按真实 policy（allow/add 均不含本臂）
  for (const id of ['high_hold_retail', 'market_maker_regular_pit', 'normal']) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(pol(id)), trendFactors: { [KEY]: 100 }, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true, `${id} pass`);
    assert.ok(!r.gates.some((g) => g.id === ARM && g.blocked), `${id} 不拦`);
  }
  // armed allow 指定别臂：本臂未激活不拦、不出现
  const other = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['wash_wallet_cluster'], trendFactors: { [KEY]: 100 }, pruneInactiveArms: true });
  assert.strictEqual(other.pass, true);
  assert.ok(!other.gates.some((g) => g.id === ARM));
  // 含本臂 allow 但未知键/null：安全 fail-open
  for (const tf of [{}, { [KEY]: null }, { [KEY]: 'x' }, { unknownKey: 1 }]) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true);
  }
});

console.log('E. 页面镜像 / 模板 / 源码接线锁');
check('E1 信号页类别镜像与后端一致；模板版本 ?v=516', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'participation'`).test(js));
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?epr_gmgn_crowd_high:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=529'));
});
check('E2 源码接线：FP 常量/臂函数/evalArm/onlyHits/buildFactorGates/门行/导出；router 仅 target policy', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const EPR_GMGN_CROWD_HIGH_THRESHOLD = 75;'));
  assert.ok(fp.includes('function armEprGmgnCrowdHigh(tf)'));
  assert.ok(fp.includes("const eprGmgnCrowdHigh = evalArm('epr_gmgn_crowd_high', () => armEprGmgnCrowdHigh(opts.trendFactors || null));"));
  assert.ok(fp.includes('...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes('trendFactors: opts.trendFactors || null,'));
  assert.ok(fp.includes("id: 'epr_gmgn_crowd_high', label: '参与结构·GMGN 聚合路由用户持筹占比过高',"));
  assert.ok(fp.includes('epr_gmgn_crowd_high: [\'epr_gmgn_crowd_high\'],'));
  assert.ok(fp.includes('epr_gmgn_crowd_high: \'participation\''));
  assert.ok(fp.includes('EPR_GMGN_CROWD_HIGH_THRESHOLD, armEprGmgnCrowdHigh,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(rsrc.includes("factorCheckArmActivate: ['epr_rebound_chase_5s_high', 'epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump'],"));
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'epr_gmgn_crowd_high'/g) || []).length, 1, '注册表代码仅 target 1 处');
});

console.log('F. BacktestEngine triggerOnly 路径回归');
(async () => {
  await checkAsync('F1 triggerOnly 触发后用完整因子表重建 fireFactors：门层拿到 gmgnUserPct=80 且 C1 拒', async () => {
    const triggerFactors = { currentPrice: 1, currentPriceBnb: 1e-8, earlyReturn: 0, age: 1, tradeCount: 5, tokenAgeSec: 100 };
    const fullFactors = { ...triggerFactors, [KEY]: 80 };
    const calls = { full: 0, evalTrigger: null, fireFactors: null, fpResult: null };
    const e = Object.create(BacktestEngine.prototype);
    e._experimentId = 'exp-c1-trigger-only';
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
        return { id: 's1', name: 'P33', condition: 'x', cards: 4, signalGate: { maxTriggers: 3, triggerCooldownSec: 30, fpRetry: 0, bpPassLevels: ['good', 'neutral'] } };
      },
      getAllStrategies: () => [],
    };
    e._signalGateReal = true;
    e._sgExcludedIds = null;
    e._signalGateExcludedIds = () => null;
    e._premiseEnabled = false;
    e._buySignalThrottle = { admit: () => ({ ok: true }) };
    e._classifyPointType = () => ({ type: ID, version: 'PT329', policy: TYPE.policy, snapshot: {} });
    e._gateLayerUnified = true;
    e._gateLayerEvaluate = async (addr, gateToken, faState, signalId, strategy, fireFactors) => {
      calls.fireFactors = fireFactors;
      const fpRes = FP.evaluateFactorPreBuy(cleanSnapshot(), {
        armAllow: GL.resolveGateActivation(TYPE.policy).fpActiveArms,
        trendFactors: fireFactors,
        pruneInactiveArms: true,
      });
      calls.fpResult = fpRes;
      return { pass: fpRes.pass, primary: fpRes.pass ? null : { gate: 'fp', code: fpRes.reason }, reason: fpRes.reason };
    };
    e._sgRecordTrigger = () => {};
    e._sgTriggerCount = () => 0;
    e._updateSignalMetadata = async () => {};
    e._fpRetryOnReject = async () => {};
    e._tokenMeta = new Map();
    e._writeBufferEnabled = true;
    e._writeBuffer = { addSignalInsert() {} };
    e.logger = { info() {}, warn() {}, error() {} };
    const token = { token: '0xabc', chain: 'bsc', symbol: 'T', status: 'monitoring', strategyExecutions: { s1: { count: 0 } } };
    const r = await BacktestEngine.prototype._evaluateBuyPath.call(e, token, triggerFactors, {}, 1000, { triggerOnly: true });
    assert.strictEqual(r.success, false);
    assert.strictEqual(calls.evalTrigger, triggerFactors, '触发评估用触发子集');
    assert.strictEqual(calls.full, 1, '触发后必重建完整因子表');
    assert.strictEqual(calls.fireFactors, fullFactors, '门层 fireFactors=完整因子表');
    assert.strictEqual(calls.fireFactors[KEY], 80);
    assert.strictEqual(calls.fpResult.pass, false);
    assert.strictEqual(calls.fpResult.reason, ARM);
    assert.strictEqual(calls.fpResult.gates.length, 6);
    assert.strictEqual(calls.fpResult.gates.find((g) => g.id === ARM).blocked, true);
    assert.deepStrictEqual(calls.fpResult.gates.map((g) => g.id), ['epr_rebound_chase_5s_high', ARM, 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump']);
  });
  console.log(`\n_test_epr_gmgn_crowd_high: ${pass} passed, ${fail} failed`);
  process.exitCode = fail > 0 ? 1 : 0;
})();
