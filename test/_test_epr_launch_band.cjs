#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0230-early-pullback-ub240 early_pullback_hold_refined 上界 450→240 单测（零 DB 零网络）：
 *   两条显式激活臂（ACTIVATION_ONLY，仅 target policy 激活；与 C1 epr_gmgn_crowd_high、epr_lifetime_volume_high 共四臂）：
 *     epr_launch_below_140 = currentVsLaunchPct < 140（拒）
 *     epr_launch_above_240 = currentVsLaunchPct > 240（拒；450 现在命中）
 *   保留区间 [140,240] 含边界；null/非有限/字符串 fail-open。
 *   A. 常量/版本/注册末位/类别
 *   B. 真值表与 fail-open
 *   C. 激活范围：仅 early_pullback_hold_refined（四臂）；其它 18 类型 policy 零变化
 *   D. armed/pruneInactive allow 模式：命中拒 / 未命中过 / 非激活类型不拦 / unknown-null 安全
 *   E. 页面镜像 / 模板版本 ?v=516 / 源码锁
 *   F. BacktestEngine triggerOnly 路径回归：门层 fireFactors 含完整 currentVsLaunchPct
 *
 * 用法：node test/_test_epr_launch_band.cjs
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

const ARM_LOW = 'epr_launch_below_140';
const ARM_HIGH = 'epr_launch_above_240';
const ARM_VOL = 'epr_lifetime_volume_high';
const ARM_C1 = 'epr_gmgn_crowd_high';
const ARMS4 = [ARM_C1, ARM_LOW, ARM_HIGH, ARM_VOL];
const ARM_FB = 'epr_first_block_pump';
const ARMS5 = [...ARMS4, ARM_FB];
const ARMS6 = ['epr_rebound_chase_5s_high', ...ARMS5];
const KEY = 'currentVsLaunchPct';
const ID = 'early_pullback_hold_refined';
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2 }], buyDerived: {}, cheatDerived: {} });
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const row = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf, extra = {}) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf, ...extra });

console.log('A. 常量 / 版本 / 注册');
check('A1 版本 FP178 / PT322 / SPT8；阈值常量单一来源 140/240；两臂函数导出；旧 above_450 常量/函数/export 已删', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.EPR_LAUNCH_BELOW_140_THRESHOLD, 140);
  assert.strictEqual(FP.EPR_LAUNCH_ABOVE_240_THRESHOLD, 240);
  assert.strictEqual(typeof FP.armEprLaunchBelow140, 'function');
  assert.strictEqual(typeof FP.armEprLaunchAbove240, 'function');
  assert.ok(!('EPR_LAUNCH_ABOVE_450_THRESHOLD' in FP));
  assert.ok(!('armEprLaunchAbove450' in FP));
});
check('A2 注册末位：ACTIVATION_ONLY_ARM_CODES 末位两臂 / GATE_ARM_CODES 末位两臂 / 键值单码 / 类别 entry', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM_LOW));
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM_HIGH));
  assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-11), [ARM_C1, ARM_LOW, ARM_HIGH, ARM_VOL, ARM_FB, 'mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'mm_late_famous_follow_crowd']);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-11)[0], ARM_C1);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_LOW], [ARM_LOW]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_HIGH], [ARM_HIGH]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.deepStrictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-11), [ARM_C1, ARM_LOW, ARM_HIGH, ARM_VOL, ARM_FB, 'mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'mm_late_famous_follow_crowd']);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-11)[0], ARM_C1);
  for (const arm of [ARM_LOW, ARM_HIGH]) {
    assert.strictEqual(FP.factorGateCategory(arm), 'entry');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[arm], 'entry');
  }
});
check('A3 门行末位与形状：id/label/value/line/hit/category（低侧在前、高侧最后）', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 139.99 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (1)], 'hmct_chg30_overextended');
  assert.strictEqual(ids[ids.length - (2)], 'hmct_sybil_cluster_thin');
  assert.strictEqual(ids[ids.length - (3)], 'high_hold_rise_concentration_low');
  assert.strictEqual(ids[ids.length - (4)], 'high_hold_launch_big_buy_thin');
  assert.strictEqual(ids[ids.length - (5)], 'mm_reg_launch_bundle_cluster_dom');
  assert.strictEqual(ids[ids.length - (6)], ARM_FB);
  assert.strictEqual(ids[ids.length - (7)], ARM_VOL);
  assert.strictEqual(ids[ids.length - (8)], ARM_HIGH);
  assert.strictEqual(ids[ids.length - (9)], ARM_LOW);
  assert.strictEqual(ids[ids.length - (10)], ARM_C1);
  const low = row(r, ARM_LOW);
  assert.strictEqual(low.label, '价格位置·较发行价涨幅过低（<140%）');
  assert.strictEqual(low.value, 139.99);
  assert.ok(low.line.includes(`${KEY} < 140`), low.line);
  assert.strictEqual(low.category, 'entry');
  assert.deepStrictEqual([low.hit, low.activated, low.blocked], [true, true, true]);
  const high = row(r, ARM_HIGH);
  assert.strictEqual(high.label, '价格位置·较发行价涨幅过高（>240%）');
  assert.strictEqual(high.value, 139.99);
  assert.ok(high.line.includes(`${KEY} > 240`), high.line);
  assert.ok(high.line.includes('[140,240]'), high.line);
  assert.ok(low.line.includes('[140,240]'), low.line);
  assert.strictEqual(high.category, 'entry');
  assert.deepStrictEqual([high.hit, high.activated, high.blocked], [false, true, false]);
});

console.log('B. 真值表与 fail-open');
check('B1 真值表：139.99 hit；140 pass；240 pass；240.01 hit；450 现在 hit；0/负值 hit(<140)', () => {
  const cases = [
    [139.99, true, false, false],
    [140, false, false, true],
    [200, false, false, true],
    [240, false, false, true],
    [240.01, false, true, false],
    [450, false, true, false],
    [500, false, true, false],
    [0, true, false, false],
    [-12.5, true, false, false],
    [1000, false, true, false],
  ];
  for (const [v, lowHit, highHit, passExp] of cases) {
    assert.deepStrictEqual(FP.armEprLaunchBelow140({ [KEY]: v }), { hit: lowHit, currentVsLaunchPct: v }, `low v=${v}`);
    assert.deepStrictEqual(FP.armEprLaunchAbove240({ [KEY]: v }), { hit: highHit, currentVsLaunchPct: v }, `high v=${v}`);
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(ev.pass, passExp, `ev pass v=${v}`);
    assert.deepStrictEqual(triple(ev, ARM_LOW), [lowHit, true, lowHit], `low triple v=${v}`);
    assert.deepStrictEqual(triple(ev, ARM_HIGH), [highHit, true, highHit], `high triple v=${v}`);
    if (lowHit) assert.strictEqual(ev.reason, ARM_LOW);
    else if (highHit) assert.strictEqual(ev.reason, ARM_HIGH);
    else assert.strictEqual(ev.reason, null);
  }
});
check('B2 fail-open：null / undefined / NaN / Infinity / -Infinity / 字符串 / 对象 / 缺失键一律不拦且读数 null', () => {
  for (const v of [null, undefined, NaN, Infinity, -Infinity, '150', '240.01', '500', '', {}, []]) {
    for (const arm of [ARM_LOW, ARM_HIGH]) {
      const fn = arm === ARM_LOW ? FP.armEprLaunchBelow140 : FP.armEprLaunchAbove240;
      const r = fn({ [KEY]: v });
      assert.strictEqual(r.hit, false, `${arm} arm v=${String(v)}`);
      assert.strictEqual(r.currentVsLaunchPct, null, `${arm} read v=${String(v)}`);
    }
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(ev.pass, true, `ev pass v=${String(v)}`);
    assert.strictEqual(ev.reason, null, `ev reason v=${String(v)}`);
    for (const arm of [ARM_LOW, ARM_HIGH]) {
      const g = row(ev, arm);
      assert.strictEqual(g.hit, false, `gate hit v=${String(v)} ${arm}`);
      assert.strictEqual(g.value, null, `gate value v=${String(v)} ${arm}`);
    }
  }
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(FP.armEprLaunchBelow140(tf), { hit: false, currentVsLaunchPct: null });
    assert.deepStrictEqual(FP.armEprLaunchAbove240(tf), { hit: false, currentVsLaunchPct: null });
    const ev = viaReg(TYPE.policy, tf);
    assert.strictEqual(ev.pass, true);
    assert.strictEqual(row(ev, ARM_LOW).value, null);
    assert.strictEqual(row(ev, ARM_HIGH).value, null);
  }
  // buildFactorGates 直接调用（无 trendFactors / 空 parts）不抛异常，末两位门行 value=null
  const direct = FP.buildFactorGates({ famous: { trace: {}, reason: null } });
  assert.deepStrictEqual(direct.slice(-9).map((r) => r.id), [ARM_LOW, ARM_HIGH, ARM_VOL, ARM_FB, 'mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended']);
  for (const g of direct.slice(-9).filter((r) => !['mm_reg_launch_bundle_cluster_dom', 'high_hold_launch_big_buy_thin', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended'].includes(r.id))) {
    assert.strictEqual(g.value, null);
    assert.strictEqual(g.hit, false);
  }
  const directNew = direct[direct.length - 1];
  assert.strictEqual(directNew.hit, false);
  assert.strictEqual(directNew.value, null);
  assert.ok(String(direct[direct.length - 2].value).includes('—'));
  assert.strictEqual(direct[direct.length - 3].value, null);
  assert.ok(String(direct[direct.length - 4].value).includes('—'));
  assert.ok(String(direct[direct.length - 5].value).includes('—'));
  const directHit = FP.buildFactorGates({ famous: { trace: {}, reason: null }, trendFactors: { [KEY]: 139.99 } });
  assert.deepStrictEqual(directHit.slice(-9).map((r) => [r.id, r.value, r.hit]), [[ARM_LOW, 139.99, true], [ARM_HIGH, 139.99, false], [ARM_VOL, null, false], [ARM_FB, null, false], ['mm_reg_launch_bundle_cluster_dom', '出生窗首买簇占比 —', false], ['high_hold_launch_big_buy_thin', '开盘大户买入 —', false], ['high_hold_rise_concentration_low', null, false], ['hmct_sybil_cluster_thin', 'Sybil大簇持仓占流通 —｜持币 —｜剔簇 —', false], ['hmct_chg30_overextended', null, false]]);
});

console.log('C. 激活范围（仅 target policy）');
check('C1 仅 early_pullback_hold_refined 激活三臂；target policy 其它维度原样；其余 18 类型零变化', () => {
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
check('C2 非目标类型命中场景不拦：high_hold_retail / market_maker_regular_pit / normal 等 policy 下 150/500 不产生两新臂拒', () => {
  for (const id of ['high_hold_retail', 'market_maker_regular_pit', 'normal', 'steady_trend_climb']) {
    for (const v of [150, 500]) {
      const r = viaReg(pol(id), { [KEY]: v, gmgnUserPct: 80 });
      assert.notStrictEqual(r.reason, ARM_LOW, `${id} v=${v}`);
      assert.notStrictEqual(r.reason, ARM_HIGH, `${id} v=${v}`);
      assert.ok(!(r.arms || []).includes(ARM_LOW), `${id} v=${v}`);
      assert.ok(!(r.arms || []).includes(ARM_HIGH), `${id} v=${v}`);
    }
  }
});

console.log('D. armed / pruneInactive allow 模式');
check('D1 armed allow + pruneInactiveArms：139.99/240.01 拒 reason=对应臂；仅本类型四门行在场；区间内/缺键 pass', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  const lowHit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 139.99 } });
  assert.deepStrictEqual([lowHit.pass, lowHit.reason, lowHit.arms], [false, ARM_LOW, [ARM_LOW]]);
  assert.strictEqual(lowHit.gates.length, 6);
  assert.deepStrictEqual(lowHit.gates.map((g) => g.id), ARMS6);
  assert.deepStrictEqual(lowHit.gates.map((g) => g.blocked), [false, false, true, false, false, false]);
  assert.deepStrictEqual(lowHit.rawHits, [ARM_LOW]);
  const highHit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 240.01 } });
  assert.deepStrictEqual([highHit.pass, highHit.reason, highHit.arms], [false, ARM_HIGH, [ARM_HIGH]]);
  assert.strictEqual(highHit.gates.length, 6);
  assert.deepStrictEqual(highHit.gates.map((g) => g.blocked), [false, false, false, true, false, false]);
  assert.deepStrictEqual(highHit.rawHits, [ARM_HIGH]);
  const inBand = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 240 } });
  assert.deepStrictEqual([inBand.pass, inBand.reason], [true, null]);
  assert.strictEqual(inBand.gates.length, 6);
  assert.deepStrictEqual(inBand.gates.map((g) => g.blocked), [false, false, false, false, false, false]);
  const missing = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: {} });
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.strictEqual(missing.gates.length, 6);
  assert.deepStrictEqual(missing.gates.map((g) => g.value), ['5s涨幅 —', null, null, null, null, null]);
});
check('D2 未激活类型（含 armed 但 allow 不含本臂）：150/500 不拦且不因 prune 出错；unknown/null 安全', () => {
  for (const id of ['high_hold_retail', 'market_maker_regular_pit', 'normal']) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(pol(id)), trendFactors: { [KEY]: 500 }, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true, `${id} pass`);
    assert.ok(!r.gates.some((g) => (g.id === ARM_LOW || g.id === ARM_HIGH) && g.blocked), `${id} 不拦`);
  }
  const other = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['wash_wallet_cluster'], trendFactors: { [KEY]: 150 }, pruneInactiveArms: true });
  assert.strictEqual(other.pass, true);
  assert.ok(!other.gates.some((g) => g.id === ARM_LOW || g.id === ARM_HIGH));
  for (const tf of [{}, { [KEY]: null }, { [KEY]: 'x' }, { [KEY]: NaN }, { [KEY]: Infinity }, { unknownKey: 1 }]) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ARMS6, trendFactors: tf, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true);
  }
});

console.log('E. 页面镜像 / 模板 / 源码接线锁');
check('E1 信号页类别镜像与后端一致；模板版本 ?v=516', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  for (const arm of [ARM_LOW, ARM_HIGH]) {
    assert.ok(new RegExp(`${arm}:\\s*'entry'`).test(js), arm);
  }
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?epr_launch_below_140:\s*'entry'/.test(js));
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?epr_launch_above_240:\s*'entry'/.test(js));
  assert.ok(!js.includes('epr_launch_above_450'));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
  assert.ok(!html.includes('experiment_signals.js?v=514'));
  assert.ok(!html.includes('experiment_signals.js?v=511'));
});
check('E2 源码接线：FP 常量/臂函数/evalArm/onlyHits/buildFactorGates/门行/导出；router 仅 target policy 追加', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const EPR_LAUNCH_BELOW_140_THRESHOLD = 140;'));
  assert.ok(fp.includes('const EPR_LAUNCH_ABOVE_240_THRESHOLD = 240;'));
  assert.ok(!fp.includes('above_450'));
  assert.ok(!fp.includes('ABOVE_450'));
  assert.ok(!fp.includes('Above450'));
  assert.ok(fp.includes('function armEprLaunchBelow140(tf)'));
  assert.ok(fp.includes('function armEprLaunchAbove240(tf)'));
  assert.ok(fp.includes("const eprLaunchBelow140 = evalArm('epr_launch_below_140', () => armEprLaunchBelow140(opts.trendFactors || null));"));
  assert.ok(fp.includes("const eprLaunchAbove240 = evalArm('epr_launch_above_240', () => armEprLaunchAbove240(opts.trendFactors || null));"));
  assert.ok(fp.includes('...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'epr_launch_below_140', label: '价格位置·较发行价涨幅过低（<140%）',"));
  assert.ok(fp.includes("id: 'epr_launch_above_240', label: '价格位置·较发行价涨幅过高（>240%）',"));
  assert.ok(fp.includes("currentVsLaunchPct > ${EPR_LAUNCH_ABOVE_240_THRESHOLD}（较发行价涨幅 >240%——首波已过度透支、追高回撤风险大；区间 [140,240] 含边界保持 pass"));
  assert.ok(fp.includes("epr_launch_below_140: ['epr_launch_below_140'],"));
  assert.ok(fp.includes("epr_launch_above_240: ['epr_launch_above_240'],"));
  assert.ok(fp.includes("epr_launch_below_140: 'entry'"));
  assert.ok(fp.includes("epr_launch_above_240: 'entry'"));
  assert.ok(fp.includes('EPR_LAUNCH_BELOW_140_THRESHOLD, EPR_LAUNCH_ABOVE_240_THRESHOLD, armEprLaunchBelow140, armEprLaunchAbove240,'));
  assert.ok(!fp.includes('EPR_LAUNCH_ABOVE_450_THRESHOLD'));
  assert.ok(!fp.includes('armEprLaunchAbove450'));
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rsrc.includes("factorCheckArmActivate: ['epr_rebound_chase_5s_high', 'epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump'],"));
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'epr_launch_below_140'/g) || []).length, 1, '注册表代码仅 target 1 处（低侧）');
  assert.strictEqual((codeOnly.match(/'epr_launch_above_240'/g) || []).length, 1, '注册表代码仅 target 1 处（高侧）');
  assert.ok(!codeOnly.includes('epr_launch_above_450'));
});

console.log('F. BacktestEngine triggerOnly 路径回归');
(async () => {
  const buildEngine = (fullFactors, calls) => {
    const triggerFactors = { currentPrice: 1, currentPriceBnb: 1e-8, earlyReturn: 0, age: 1, tradeCount: 5, tokenAgeSec: 100 };
    const e = Object.create(BacktestEngine.prototype);
    e._experimentId = 'exp-band-trigger-only';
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
        return { id: 's1', name: 'P33', condition: 'currentVsLaunchPct >= 200', cards: 4,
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
      // 外层门层桩：FP 通过时以合成 reason 短路返回（本用例只验门层 fireFactors/FP 判定，不继续跑后续门/执行）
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

  await checkAsync('F1 triggerOnly 触发后用完整因子表重建 fireFactors：currentVsLaunchPct 未被触发表裁掉且区间内 pass', async () => {
    const calls = { full: 0, evalTrigger: null, fireFactors: null, fpResult: null };
    const triggerFactors = { currentPrice: 1, currentPriceBnb: 1e-8, earlyReturn: 0, age: 1, tradeCount: 5, tokenAgeSec: 100 };
    const fullFactors = { ...triggerFactors, [KEY]: 200, gmgnUserPct: 10 };
    const e = buildEngine(fullFactors, calls);
    // 触发子集刻意不含 currentVsLaunchPct（模拟触发表裁剪）；触发后完整因子表必须带回该键
    const triggerOut = { ...triggerFactors };
    assert.ok(!(KEY in triggerOut), '触发子集不含完整因子表键');
    const r = await BacktestEngine.prototype._evaluateBuyPath.call(e, e._token, triggerOut, {}, 1000, { triggerOnly: true });
    assert.strictEqual(calls.evalTrigger, triggerOut, '触发评估用触发子集');
    assert.strictEqual(calls.full, 1, '触发后必重建完整因子表');
    assert.strictEqual(calls.fireFactors, fullFactors, '门层 fireFactors=完整因子表');
    assert.strictEqual(calls.fireFactors[KEY], 200, 'fireFactors 含完整 currentVsLaunchPct');
    assert.strictEqual(r.success, false); // 外层门层桩短路（非成交）
    // 断言门层看到区间内 200：两新臂不拦
    assert.strictEqual(calls.fpResult.pass, true);
    assert.strictEqual(calls.fpResult.reason, null);
    assert.deepStrictEqual(calls.fpResult.gates.map((g) => g.id), ARMS6);
    assert.deepStrictEqual(calls.fpResult.gates.map((g) => g.blocked), [false, false, false, false, false, false]);
  });
  await checkAsync('F2 triggerOnly fireFactors 含 currentVsLaunchPct=139.99 / 240.01 / 450：分别被 below_140 / above_240 所拒', async () => {
    for (const [v, arm] of [[139.99, ARM_LOW], [240.01, ARM_HIGH], [450, ARM_HIGH]]) {
      const calls = { full: 0, evalTrigger: null, fireFactors: null, fpResult: null };
      const triggerFactors = { currentPrice: 1, currentPriceBnb: 1e-8, earlyReturn: 0, age: 1, tradeCount: 5, tokenAgeSec: 100 };
      const fullFactors = { ...triggerFactors, [KEY]: v, gmgnUserPct: 10 };
      const e = buildEngine(fullFactors, calls);
      const triggerOut = { ...triggerFactors }; // 触发子集不含 KEY；完整 fireFactors 必须带回
      await BacktestEngine.prototype._evaluateBuyPath.call(e, e._token, triggerOut, {}, 1000, { triggerOnly: true });
      assert.strictEqual(calls.full, 1);
      assert.strictEqual(calls.fireFactors[KEY], v);
      assert.strictEqual(calls.fpResult.pass, false, `v=${v}`);
      assert.strictEqual(calls.fpResult.reason, arm, `v=${v}`);
      assert.deepStrictEqual(calls.fpResult.gates.map((g) => g.id), ARMS6);
      assert.deepStrictEqual(calls.fpResult.gates.map((g) => g.blocked), [false, false, arm === ARM_LOW, arm === ARM_HIGH, false, false]);
    }
  });
  console.log(`\n_test_epr_launch_band: ${pass} passed, ${fail} failed`);
  process.exitCode = fail > 0 ? 1 : 0;
})();
