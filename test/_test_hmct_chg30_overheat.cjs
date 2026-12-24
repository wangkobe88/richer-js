#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0400-hmct-chg30-overheat 单测（零 DB 零网络）：
 *   high_momentum_cool_turnover 新增显式激活臂 hmct_chg30_overextended = chg30Pct >= 211.5（拒）：
 *     - label「点位形态·30 秒涨幅过热」/ category entry
 *     - 仅 high_momentum_cool_turnover policy.factorCheckArmActivate 末位追加（12→13 臂）
 *     - 不修改 P25 触发腿 condition / 注册表判据 / 主包 / 卖侧 / 其它 18 类型 / 零新 FA 键
 *     - FP160→FP161；PT302→PT303；SPT8 不变；模板 ?v=515→516
 *     - 键缺失/null/undefined/NaN/Infinity/非数 fail-open 不命中
 *
 *   A. 常量 / 版本 / 注册 / 门行
 *   B. 真值表与 fail-open（含阈值空档掩码锁定 209.64 放行 / 213.09 命中）
 *   C. 激活范围：仅 high_momentum_cool_turnover（13 臂）；其它 18 类型零变化
 *   D. armed / pruneInactive allow 模式：门行三元组 / 链序 / 未激活类型不拦
 *   E. 页面镜像 / 模板版本 / 源码接线锁 / 触发层与主包零改动
 *
 * 用法：node test/_test_hmct_chg30_overheat.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'hmct_chg30_overextended';
const KEY = 'chg30Pct';
const ID = 'high_momentum_cool_turnover';
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
const ARMS13 = [
  'mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_dev_partial_sell',
  'mm_exact_roundtrip', 'mm_thin_main_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth',
  'mm_early_low_exact_sell', 'dev_unwound', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant',
  'hmct_sybil_cluster_thin', ARM, 'hmct_holders_ex_dust_low',
];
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

console.log('A. 常量 / 版本 / 注册 / 门行');
check('A1 版本 FP178 / PT322 / SPT8；阈值常量单一来源 211.5；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.HMCT_CHG30_OVEREXTENDED_THRESHOLD, 211.5);
  assert.strictEqual(typeof FP.armHmctChg30Overextended, 'function');
});
check('A2 注册末位：ACTIVATION_ONLY_ARM_CODES 末位 / GATE_ARM_CODES 末位 / 键值单码 / 类别 entry', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-2)[0], ARM);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-3)[0], 'hmct_sybil_cluster_thin');
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-2)[0], ARM);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-3)[0], 'hmct_sybil_cluster_thin');
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
});
check('A3 门行末位与形状：id/label/value/line/hit/category', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 211.5 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - 1], ARM);
  assert.strictEqual(ids[ids.length - 2], 'hmct_sybil_cluster_thin');
  const g = row(r, ARM);
  assert.strictEqual(g.label, '点位形态·30 秒涨幅过热');
  assert.strictEqual(g.value, 211.5);
  assert.ok(g.line.includes(`${KEY} >= 211.5`), g.line);
  assert.ok(g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.category, 'entry');
  assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, true, true]);
});

console.log('B. 真值表与 fail-open');
check('B1 真值表：211.49 pass / 211.5 hit / 211.51 hit；209.64 放行；213.09 命中；空档掩码锁定', () => {
  const cases = [
    [175.02, false, true],
    [179, false, true],
    [200, false, true],
    [209.64, false, true],
    [211.49, false, true],
    [211.5, true, false],
    [211.51, true, false],
    [213.09, true, false],
    [231.83, true, false],
    [275.11, true, false],
    [0, false, true],
    [-5, false, true],
  ];
  for (const [v, hitExp, passExp] of cases) {
    assert.deepStrictEqual(FP.armHmctChg30Overextended({ [KEY]: v }), { hit: hitExp, chg30Pct: v }, `arm v=${v}`);
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(ev.pass, passExp, `ev pass v=${v}`);
    assert.deepStrictEqual(triple(ev, ARM), [hitExp, true, hitExp], `triple v=${v}`);
    if (hitExp) assert.strictEqual(ev.reason, ARM);
    else assert.strictEqual(ev.reason, null);
  }
});
check('B2 fail-open：null / undefined / NaN / Infinity / -Infinity / 字符串 / 对象 / 缺失键一律不拦且读数 null', () => {
  for (const v of [null, undefined, NaN, Infinity, -Infinity, '211.5', '211.5x', BigInt(211), '', {}, [], true]) {
    const r = FP.armHmctChg30Overextended({ [KEY]: v });
    assert.strictEqual(r.hit, false, `arm v=${String(v)}`);
    assert.strictEqual(r.chg30Pct, null, `read v=${String(v)}`);
    const ev = viaReg(TYPE.policy, { [KEY]: v });
    assert.strictEqual(ev.pass, true, `ev pass v=${String(v)}`);
    assert.strictEqual(ev.reason, null, `ev reason v=${String(v)}`);
    const g = row(ev, ARM);
    assert.strictEqual(g.hit, false, `gate hit v=${String(v)}`);
    assert.strictEqual(g.value, null, `gate value v=${String(v)}`);
  }
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(FP.armHmctChg30Overextended(tf), { hit: false, chg30Pct: null });
    const ev = viaReg(TYPE.policy, tf);
    assert.strictEqual(ev.pass, true);
    assert.strictEqual(row(ev, ARM).value, null);
  }
  const missing = viaReg(TYPE.policy, { foo: 1 });
  assert.strictEqual(missing.pass, true);
  assert.strictEqual(row(missing, ARM).hit, false);
  assert.strictEqual(row(missing, ARM).value, null);
  // buildFactorGates 直接调用（无 trendFactors / 空 parts）不抛异常，末位门行 value=null/hit=false
  const direct = FP.buildFactorGates({ famous: { trace: {}, reason: null } });
  assert.strictEqual(direct[direct.length - 1].id, ARM);
  assert.strictEqual(direct[direct.length - 1].value, null);
  assert.strictEqual(direct[direct.length - 1].hit, false);
  const directHit = FP.buildFactorGates({ famous: { trace: {}, reason: null }, trendFactors: { [KEY]: 213.09 } });
  assert.deepStrictEqual(
    [directHit[directHit.length - 1].id, directHit[directHit.length - 1].value, directHit[directHit.length - 1].hit],
    [ARM, 213.09, true],
  );
});

console.log('C. 激活范围（仅 high_momentum_cool_turnover）');
check('C1 HMCT policy = 15 臂（末位 hmct_holders_ex_dust_low；本臂列前），其它维度原样；其余 18 类型零变化', () => {
  assert.deepStrictEqual(TYPE.policy, {
    factorCheckArms: 'skip', factorCheckArmActivate: ARMS13,
    actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
  });
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.length, 15);
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [ID]);
  assert.strictEqual(R.POINT_TYPES.length, 29);
  for (const t of R.POINT_TYPES) {
    if (t.id === ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活 ${ARM}`);
  }
  const act = GL.resolveGateActivation(TYPE.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, ARMS13);
  assert.strictEqual(act.af, 'pass');
  assert.strictEqual(act.cheat, 'skip');
  assert.strictEqual(act.bp, 'stuffingOnly');
  assert.strictEqual(GL.gateUsage(act).fp, true);
  assert.strictEqual(GL.gateUsage(act).af, false);
  assert.strictEqual(GL.gateUsage(act).cheat, false);
});
check('C2 非目标类型命中场景不拦：其它类型 policy 下 chg30Pct=275.11 不产生本臂拒', () => {
  for (const id of ['high_hold_retail', 'market_maker_regular_pit', 'normal', 'steady_trend_climb', 'early_pullback_hold_refined', 'mm_early_confirm']) {
    const r = viaReg(pol(id), { [KEY]: 275.11 });
    assert.notStrictEqual(r.reason, ARM, `${id}`);
    assert.ok(!(r.arms || []).includes(ARM), `${id}`);
  }
});

console.log('D. armed / pruneInactive allow 模式');
check('D1 armed allow + pruneInactiveArms：211.5/213.09 拒 reason=本臂；14 门行在场；209.64/211.49/缺键 pass', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  for (const v of [211.5, 213.09, 231.83, 275.11]) {
    const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: v } });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]], `v=${v}`);
    assert.strictEqual(hit.gates.length, 15, `gates v=${v}`);
    assert.deepStrictEqual([...hit.gates.map((g) => g.id)].sort(), [...ARMS13].sort());
    assert.strictEqual(hit.gates[hit.gates.length - 1].id, ARM, '门行末位为本臂');
    assert.deepStrictEqual(triple(hit, ARM), [true, true, true]);
    assert.deepStrictEqual(hit.rawHits, [ARM]);
  }
  for (const v of [175.02, 179, 209.64, 211.49]) {
    const keep = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: v } });
    assert.deepStrictEqual([keep.pass, keep.reason], [true, null], `v=${v}`);
    assert.strictEqual(keep.gates.length, 15);
    assert.deepStrictEqual(triple(keep, ARM), [false, true, false]);
    assert.deepStrictEqual(keep.rawHits, []);
  }
  const missing = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: {} });
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.strictEqual(missing.gates.length, 15);
  assert.strictEqual(row(missing, ARM).value, null);
  assert.deepStrictEqual(triple(missing, ARM), [false, true, false]);
});
check('D2 未激活类型（含 armed 但 allow 不含本臂）：chg30Pct=275.11 不拦；unknown/null 安全', () => {
  for (const id of ['high_hold_retail', 'market_maker_regular_pit', 'normal']) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(pol(id)), trendFactors: { [KEY]: 275.11 }, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true, `${id} pass`);
    assert.ok(!r.gates.some((g) => g.id === ARM && g.blocked), `${id} 不拦`);
  }
  const other = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['wash_wallet_cluster'], trendFactors: { [KEY]: 275.11 }, pruneInactiveArms: true });
  assert.strictEqual(other.pass, true);
  assert.ok(!other.gates.some((g) => g.id === ARM));
  for (const tf of [{}, { [KEY]: null }, { [KEY]: 'x' }, { [KEY]: NaN }, { [KEY]: Infinity }, { unknownKey: 1 }]) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ARMS13, trendFactors: tf, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
  }
});
check('D3 门行三元组与链序：非 armed 全量视图仍展示本臂（activated 恒 false、不拦）；armed 仅本臂命中拒因', () => {
  const full = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 275.11 } });
  assert.strictEqual(full.pass, true, '非 allow/非 add 路径显式激活臂不参与常规臂链');
  const g = row(full, ARM);
  assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, false, false]);
  assert.ok(!full.arms.includes(ARM));
  const armed = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(TYPE.policy), trendFactors: { [KEY]: 275.11 } });
  assert.deepStrictEqual([armed.pass, armed.reason, armed.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(armed, ARM), [true, true, true]);
  assert.strictEqual(armed.gates.filter((x) => x.blocked).length, 1);
});

console.log('E. 页面镜像 / 模板 / 源码接线锁 / 触发层与主包零改动');
check('E1 信号页类别镜像与后端一致；模板版本 ?v=516；旧 515 不再引用', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'entry'`).test(js), ARM);
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?hmct_chg30_overextended:\s*'entry'/.test(js));
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?hmct_chg30_overextended:\s*'entry'[\s\S]*?FACTOR_GATE_CATEGORY_BY_ID:END/.test(js), '镜像须落在 BY_ID 块内');
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
  assert.ok(!html.includes('experiment_signals.js?v=521'));
});
check('E2 源码接线：FP 常量/臂函数/evalArm/onlyHits/buildFactorGates/门行/注册/导出；版本 FP161', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const FACTOR_PREBUY_VERSION = \'FP184\';'));
  assert.ok(fp.includes('const HMCT_CHG30_OVEREXTENDED_THRESHOLD = 211.5;'));
  assert.ok(fp.includes('function armHmctChg30Overextended(tf)'));
  assert.ok(fp.includes("const hmctChg30Overextended = evalArm('hmct_chg30_overextended', () => armHmctChg30Overextended(opts.trendFactors || null));"));
  assert.ok(fp.includes('...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'hmct_chg30_overextended', label: '点位形态·30 秒涨幅过热',"));
  assert.ok(fp.includes("hmct_chg30_overextended: ['hmct_chg30_overextended'],"));
  assert.ok(fp.includes("hmct_chg30_overextended: 'entry'"));
  assert.ok(fp.includes("'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'mm_late_famous_follow_crowd']);"));
  assert.ok(fp.includes('HMCT_CHG30_OVEREXTENDED_THRESHOLD, armHmctChg30Overextended,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rsrc.includes("'mm_post_peak_small_buy_dominant', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'hmct_holders_ex_dust_low'],"));
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'hmct_chg30_overextended'/g) || []).length, 1, '注册表代码仅 HMCT 1 处');
});
check('E3 触发层 P25 / 注册表判据 / 主包 / 卖侧零改动：无新臂引用、P25 condition ≡ 注册表', () => {
  const L25 = PACK.buyLegs.find((l) => l.priority === 25);
  assert.ok(L25, '主包 P25 缺位');
  assert.strictEqual(L25.pointType, ID);
  assert.strictEqual(L25.condition, R.HIGH_MOMENTUM_COOL_TURNOVER_CONDITION);
  assert.strictEqual(TYPE.condition, R.HIGH_MOMENTUM_COOL_TURNOVER_CONDITION);
  assert.strictEqual(TYPE.condition,
    `${R.MM_ORGANIC_MOMENTUM_BASE_CONDITION} AND chg30Pct >= 175 AND relTrades180s <= 70 AND buyCount <= 42`);
  assert.strictEqual(PACK.buyLegs.length, 22);
  const packSrc = fs.readFileSync(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'), 'utf8');
  assert.ok(!packSrc.includes(ARM), '主包/部署脚本不得引用本臂');
  assert.ok(!packSrc.includes('hmct_chg30_overextended'), '主包/部署脚本不得引用本臂');
  const sellSrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'), 'utf8');
  assert.ok(!sellSrc.includes(ARM), '卖侧不得引用本臂');
  // 注册表判据不含本臂（仅 policy 激活）
  const routerSrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(!/HIGH_MOMENTUM_COOL_TURNOVER_CONDITION\s*=[^;]*hmct_chg30_overextended/.test(routerSrc));
  // P25 signalGate 不变（maxTriggers 3 / triggerCooldownSec 3 / maxExecutions null）
  assert.strictEqual(L25.maxExecutions, null);
  assert.deepStrictEqual(L25.signalGate, { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 3 });
});

console.log(`\n_test_hmct_chg30_overheat: ${pass} passed, ${fail} failed`);
process.exitCode = fail > 0 ? 1 : 0;
